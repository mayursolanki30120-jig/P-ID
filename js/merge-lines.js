/* P&ID Designer — merge-lines.js: PID.MergeLines (lines that one side has cut or joined; no DOM; for js/merge-lib.js)
 * A valve put into a line cuts it in two (PID.Pipes.insertInline), and deleting the valve joins the two pieces again
 * (PID.Pipes.beforeDelete). Compared field by field that is a line that has become shorter, a new line and a new valve, and what the
 * other side has changed on the line would reach only one of the pieces, or both sides would end with lines on top of each other.
 * So the same cuts and joins are made in all three versions first; then only what somebody has really changed is left to compare.
 *
 * A version of a sheet is a "book": {ids (order), at (id -> item), defs (own symbols)}. Items are never changed, only replaced.
 */
(function (PID) {
  'use strict';

  const NEAR = 0.6, EXACT = 0.05;   // on the same place; on the line itself
  const EDGE = 2;                   // the shortest piece of line beside a valve, as in js/pipes.js
  const OTHER = { from: 'to', to: 'from' }, FLIP = { start: 'end', end: 'start' }, ENDS = ['from', 'to'];
  const round = v => Math.round(v * 1e6) / 1e6;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const same = (a, b) => PID.MergeLib.same(a, b);
  const isLine = p => !!p && p.type === 'pipe' && Array.isArray(p.points) && p.points.length > 1;
  const tip = (p, e) => p.points[e === 'from' ? 0 : p.points.length - 1];
  const flip = p => Object.assign({}, p, { points: p.points.slice().reverse(), from: p.to, to: p.from, arrow: FLIP[p.arrow] || p.arrow });
  /** A line that runs the other way, as js/pipes.js reverses it. */
  const reverse = p => Object.assign(flip(p), typeof p.labelPos === 'number' ? { labelPos: round(1 - p.labelPos) } : null);

  /** Points without the ones that are not needed, as js/pipes.js stores them. */
  function tidy(pts) {
    const out = [];
    for (const p of pts) { const l = out[out.length - 1]; if (!l || Math.abs(l[0] - p[0]) > 1e-4 || Math.abs(l[1] - p[1]) > 1e-4) out.push([+p[0], +p[1]]); }
    return (out.length > 2 ? PID.Geom.simplifyPolyline(out) : out).map(p => [round(p[0]), round(p[1])]);
  }
  /** The place on a line that is nearest to a point: {x, y, d (how far away), seg, run (length of the line up to it)}. */
  function nearest(points, at) {
    let best = { d: Infinity }, run = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const q = PID.Geom.distToSegment(at, points[i], points[i + 1]);
      if (q.d < best.d) best = { x: q.x, y: q.y, d: q.d, seg: i, run: run + dist(points[i], [q.x, q.y]) };
      run += dist(points[i], points[i + 1]);
    }
    return best;
  }
  /** Do both points lie on one straight piece of the line? -> {seg, back: b comes before a} or null. */
  function onPiece(points, a, b) {
    for (let i = 0; i < points.length - 1; i++) {
      if ([a, b].every(q => PID.Geom.distToSegment(q, points[i], points[i + 1]).d <= EXACT)) return { seg: i, back: dist(points[i], b) < dist(points[i], a) };
    }
    return null;
  }

  /* ---------------------------------------------- books ---------------------------------------------------- */

  const book = (items, defs) => ({ ids: items.map(i => i.id), at: new Map(items.map(i => [i.id, i])), defs: defs || {}, turned: new Set() });
  const items = V => V.ids.filter(id => V.at.has(id)).map(id => V.at.get(id));
  /** Add an item behind another one. */
  function put(V, it, behind) {
    if (!V.at.has(it.id)) {
      V.ids = V.ids.filter(id => id !== it.id);
      V.ids.splice(V.ids.indexOf(behind) + 1, 0, it.id);
    }
    V.at.set(it.id, it);
  }
  /** Bring an item back that S has deleted, at its place in the order. */
  function restore(S, B, it) {
    let i = B.ids.indexOf(it.id) - 1;
    while (i >= 0 && !S.at.has(B.ids[i])) i--;
    put(S, it, B.ids[i]);
  }
  /** Lines at a component: [{p, e (which end), port}]. */
  function hang(V, id) {
    const out = [];
    for (const p of V.at.values()) if (isLine(p)) for (const e of ENDS) if (p[e] && p[e].item === id && p[e].port !== 'tee') out.push({ p, e, port: p[e].port });
    return out;
  }
  const defOf = (V, c) => V.defs[c.symbol] || PID.Symbols.get(c.symbol);
  /** The line into the first and the line out of the second port of a component that sits in a line, or null. */
  function pair(V, id) {
    const c = V.at.get(id), d = c && c.type === 'component' && defOf(V, c);
    if (!d || !d.inline || !d.ports || d.ports.length < 2) return null;
    const h = hang(V, id), [a, b] = [0, 1].map(i => h.filter(x => x.port === d.ports[i].id));
    return a.length === 1 && b.length === 1 && a[0].p !== b[0].p ? [a[0], b[0]] : null;
  }
  /** Branches on a line go to another one: test(place of the branch). */
  function moveTees(V, from, to, test) {
    for (const p of Array.from(V.at.values())) if (isLine(p)) for (const e of ENDS) {
      const q = V.at.get(p.id);
      if (q[e] && q[e].item === from && q[e].port === 'tee' && test(tip(q, e))) V.at.set(q.id, Object.assign({}, q, { [e]: { item: to, port: 'tee' } }));
    }
  }

  /* ---------------------------------------------- joins ---------------------------------------------------- */

  /** Take a component out of its line, as js/pipes.js does it: the line into it goes on to the end of the other one. */
  function join(V, id) {
    const pr = pair(V, id);
    if (!pr) return false;
    const [a, b] = pr, n1 = a.e === 'to' ? a.p : flip(a.p), n2 = b.e === 'from' ? b.p : flip(b.p);
    const start = n1.arrow === 'start' || n1.arrow === 'both', end = n2.arrow === 'end' || n2.arrow === 'both', mid = n1.arrow === 'mid' || n2.arrow === 'mid';
    V.at.set(a.p.id, Object.assign({}, a.p, { points: tidy(n1.points.concat(n2.points)), from: n1.from, to: n2.to, arrow: start && end ? 'both' : start ? 'start' : end ? 'end' : mid ? 'mid' : 'none' }));
    moveTees(V, b.p.id, a.p.id, () => true);
    V.at.delete(b.p.id); V.at.delete(id);
    return true;
  }
  /** The same in a version where it is not simply between two lines any more. b = the joined line in the base, second = its second piece. */
  function takeOut(V, id, b, second) {
    if (join(V, id)) return;
    const x = V.at.get(b.id), y = V.at.get(second), free = p => Object.assign({}, p, { id: b.id }, ...ENDS.filter(e => p[e] && p[e].item === id).map(e => ({ [e]: null })));
    if (isLine(x) !== isLine(y)) { // one of the two was deleted there: the other one hangs on nothing now
      V.at.set(b.id, free(isLine(x) ? x : y));
      if (!x) { V.ids[V.ids.indexOf(second)] = b.id; if (V.turned.has(second)) V.turned.add(b.id); moveTees(V, second, b.id, () => true); }
    } else if (isLine(x) && ENDS.some(e => x[e] && x[e].item === id)) V.at.set(b.id, Object.assign({}, x, { points: b.points, from: b.from, to: b.to, arrow: b.arrow }));
    V.at.delete(id); V.at.delete(second);
  }
  /** Has S deleted the component and gone on with one line where the base has two? -> the pieces of that line now, or null. */
  function joined(S, B, id) {
    const pr = S.at.has(id) ? null : pair(B, id);
    if (!pr) return null;
    const [a, b] = pr, x = S.at.get(a.p.id);
    if (!isLine(x) || S.at.has(b.p.id)) return null;
    const far = OTHER[b.e], goal = b.p[far], at = tip(b.p, far);
    const now = [x].concat(chain(S, B, x.id).map(c => S.at.get(c.piece)));
    const there = now.some(q => ENDS.some(e => (goal && same(q[e], goal)) || dist(tip(q, e), at) <= NEAR)); // it ends where the second one ended
    return there || now.some(q => onPiece(q.points, tip(a.p, a.e), tip(b.p, b.e))) ? now : null;
  }
  const ROUTE = new Set(['id', 'type', 'points', 'from', 'to', 'arrow', 'labelPos', 'labelDx', 'labelDy', 'locked']);
  /** fn(name, value in x, in y, …) for every value that is not about where the lines run; stops when it returns true. */
  function values(list, fn) {
    const keys = l => new Set([].concat(...l.map(x => Object.keys(x || {}))));
    for (const k of keys(list)) {
      if (ROUTE.has(k)) continue;
      const v = list.map(x => x[k]);
      if (v.some(isObj)) { for (const n of keys(v.filter(isObj))) if (fn([k, n], ...v.map(x => (isObj(x) ? x[n] : undefined)))) return true; } else if (fn([k], ...v)) return true;
    }
    return false;
  }
  /** Did O change something on the second line that it did not change on the first one as well? A join would lose it. */
  function onlySecond(O, B, id) {
    const [a, b] = pair(B, id), x = O.at.get(a.p.id), y = O.at.get(b.p.id);
    return isLine(x) && isLine(y) && values([b.p, y, x], (k, was, now, first) => !same(was, now) && !same(now, first));
  }
  /** Put a component back into the line `now` that S has made of two; -> where it is there: see cutAt. */
  function unjoin(S, B, id, now) {
    const [a, b] = pair(B, id), pin = tip(a.p, a.e), pout = tip(b.p, b.e), mid = [(pin[0] + pout[0]) / 2, (pin[1] + pout[1]) / 2];
    const hit = now.map(q => ({ q, on: onPiece(q.points, pin, pout) })).find(h => h.on), q = hit ? hit.q : now.slice().sort((x, y) => nearest(x.points, mid).d - nearest(y.points, mid).d)[0];
    const x = S.at.get(a.p.id), c = B.at.get(id);
    restore(S, B, c);
    const r = cutAt(S, { id: q.id, root: hit && hit.on.back ? 'to' : 'from' }, { comp: id, piece: b.p.id, inPort: a.port, outPort: b.port, pin, pout }, c, defOf(B, c), [a.p, b.p]);
    // its own values, with what S has changed on the whole line
    const y = S.at.get(b.p.id), old = Object.assign({}, b.p);
    values([a.p, x], (k, was, is) => { if (!same(was, is)) { if (k.length > 1) old[k[0]] = Object.assign({}, old[k[0]], { [k[1]]: is }); else old[k[0]] = is; } });
    S.at.set(y.id, Object.assign(old, { points: y.points, from: y.from, to: y.to, arrow: y.arrow }));
    return r.spot;
  }
  /** Ends that S has lost because it deleted the item they hang on: they get it back. */
  function relink(S, B, id) {
    for (const p of B.at.values()) if (isLine(p)) for (const e of ENDS) {
      const s = p[e] && p[e].item === id && S.at.get(p.id);
      if (isLine(s) && !s[e] && !ENDS.some(k => same(s[k], p[e]))) S.at.set(p.id, Object.assign({}, s, { [e]: p[e] }));
    }
  }

  /** Reversing a line changes its direction and not its route: for the comparison every line of S runs as it does in the base.
   *  S.turned remembers which ones did not; see settle. */
  function straight(S, B) {
    for (const [id, b] of Array.from(B.at)) {
      const s = S.at.get(id);
      if (s === b || !isLine(b) || !isLine(s)) continue;
      const cuts = chain(S, B, id), line = [{ id, root: cuts.length ? cuts[0].root : 'from' }].concat(cuts.map(c => ({ id: c.piece, root: c.end }))), n = line.length - 1;
      const is = (l, e, k) => { const p = S.at.get(l.id); return b[k] ? same(p[e], b[k]) : !p[e] && dist(tip(p, e), tip(b, k)) <= NEAR; };
      const start = k => is(line[0], line[0].root, k), end = k => is(line[n], OTHER[line[n].root], k), ways = [start('from') || end('to'), start('to') || end('from')];
      const far = (x, y) => dist(tip(S.at.get(line[0].id), line[0].root), tip(b, x)) + dist(tip(S.at.get(line[n].id), OTHER[line[n].root]), tip(b, y));
      const back = ways[0] === ways[1] ? !ways[0] && far('to', 'from') < far('from', 'to') - NEAR : ways[1]; // when it hangs on nothing any more: by the place
      const now = line.map(l => { const p = S.at.get(l.id), turn = (l.root === 'to') !== back; return { p: turn ? reverse(p) : p, turn }; });
      if (now.every(x => !x.turn) && !(back && n)) continue;
      const to = new Map(line.map((l, i) => [l.id, back ? line[(i + 1) % (n + 1)].id : l.id])); // the piece at the start of the base line has its id
      const had = line.map(l => S.turned.has(l.id));
      line.forEach((l, i) => { const k = to.get(l.id); S.at.set(k, k === l.id ? now[i].p : Object.assign({}, now[i].p, { id: k })); S.turned[had[i] !== now[i].turn ? 'add' : 'delete'](k); });
      if (back && n) for (const p of Array.from(S.at.values())) if (isLine(p) && ENDS.some(e => p[e] && p[e].port === 'tee' && to.has(p[e].item))) {
        S.at.set(p.id, Object.assign({}, p, ...ENDS.filter(e => p[e] && p[e].port === 'tee' && to.has(p[e].item)).map(e => ({ [e]: { item: to.get(p[e].item), port: 'tee' } }))));
      }
    }
  }

  /* ---------------------------------------------- cuts ----------------------------------------------------- */

  /** What S has put into a line of the base: [{comp, piece (the new line behind it), end (its end at comp), inPort, outPort, pin, pout}]. */
  function chain(S, B, id) {
    const b = B.at.get(id), was = new Set(ENDS.map(e => b[e] && b[e].item)), out = [], seen = new Set([id]);
    const next = (p, e) => {
      const c = p[e], pr = c && c.port !== 'tee' && !was.has(c.item) ? pair(S, c.item) : null;
      const q = pr && pr.some(x => x.p.id === p.id && x.e === e) && pr.find(x => x.p.id !== p.id);
      return q && !B.at.has(q.p.id) && !seen.has(q.p.id) ? { comp: c.item, piece: q.p.id, end: q.e, inPort: c.port, outPort: q.port, pin: tip(p, e), pout: tip(q.p, q.e), root: OTHER[e] } : null;
    };
    for (const e0 of ['to', 'from']) {
      let p = S.at.get(id), e = e0, x;
      while ((x = next(p, e))) { seen.add(x.piece); out.push(x); p = S.at.get(x.piece); e = OTHER[x.end]; }
      if (out.length) break;
    }
    return out;
  }
  /** One line of `items` without the valves that were put into it since the base. */
  function whole(items, base, id, defs) {
    const V = book(items, defs), B = book(base || [], defs), was = V.at.get(id);
    if (isLine(was) && isLine(B.at.get(id))) chain(V, B, id).forEach(c => join(V, c.comp));
    return V.at.get(id) || was;
  }
  /** The same without what was only drawn on from the end of the line. */
  function cutsOf(S, B, id) {
    const all = chain(S, B, id);
    if (!all.length) return all;
    const b = B.at.get(id), end = all[all.length - 1], z = S.at.get(end.piece), e = OTHER[end.end];
    if (ENDS.some(k => (b[k] ? same(z[e], b[k]) : !z[e] && dist(tip(z, e), tip(b, k)) <= NEAR))) return all; // it still ends where the line ended
    const n = all.findIndex(c => !onPiece(b.points, c.pin, c.pout));
    return n < 0 ? all : all.slice(0, n);
  }

  /** Where the component can sit in a line: exactly where it is, else at the nearest place that is long enough ({x, y, rot} = how it
   *  has to stand there), else just at the nearest point. */
  function place(points, cut, comp, def) {
    const on = onPiece(points, cut.pin, cut.pout);
    if (on && !on.back) return { seg: on.seg, pin: cut.pin, pout: cut.pout };
    const at = [(cut.pin[0] + cut.pout[0]) / 2, (cut.pin[1] + cut.pout[1]) / 2];
    let best = null;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1], k = Math.abs(a[1] - b[1]) < 1e-4 ? 0 : Math.abs(a[0] - b[0]) < 1e-4 ? 1 : -1, len = dist(a, b);
      if (k < 0 || len < 1e-4) continue;
      const way = Math.sign(b[k] - a[k]);
      for (const rot of [((+comp.rot || 0) % 360 + 360) % 360, 0, 90, 180, 270]) {
        const ps = PID.Symbols.portsWorld(Object.assign({}, comp, { x: 0, y: 0, rot }), def), p = ps.find(q => q.id === cut.inPort), q = ps.find(r => r.id === cut.outPort);
        if (!p || !q) break;
        const v = [q.x - p.x, q.y - p.y], span = Math.abs(v[k]);
        if (Math.abs(v[1 - k]) > 1e-3 || Math.sign(v[k]) !== way || span > len - 2 * EDGE) continue;
        const lo = Math.min(a[k], b[k]) + span / 2 + EDGE, hi = Math.max(a[k], b[k]) - span / 2 - EDGE;
        let t = PID.clamp(at[k], lo, hi);
        if (t !== at[k]) { const g = (t === lo ? Math.ceil(lo / 10) : Math.floor(hi / 10)) * 10; if (g >= lo && g <= hi) t = g; } // on the usual grid
        const c = [], off = [p.x, p.y].map((w, j) => (w + [q.x, q.y][j]) / 2);
        c[k] = t; c[1 - k] = a[1 - k];
        const d = dist(c, at);
        if (!best || d < best.d - 1e-6) {
          const x = round(c[0] - off[0]), y = round(c[1] - off[1]), pin = [round(x + p.x), round(y + p.y)], pout = [round(x + q.x), round(y + q.y)];
          pin[1 - k] = pout[1 - k] = a[1 - k];
          best = { d, seg: i, pin, pout, stand: { x, y, rot } };
        }
        break;
      }
    }
    if (best) return best;
    const n = nearest(points, at);
    return { seg: n.seg, pin: [round(n.x), round(n.y)], pout: [round(n.x), round(n.y)] };
  }
  /** Cut the line `cur` ({id, root: the end that belongs to the part that keeps the id}) of V for the component of `cut`.
   *  like = the two pieces of the side that has made the cut: equal routes are stored equal.
   *  -> {next: the new piece in the form of cur, spot: {comp, a, b, pin, pout, from: comp, stand}}. */
  function cutAt(V, cur, cut, comp, def, like) {
    const p = V.at.get(cur.id), back = cur.root === 'to', x = back ? flip(p) : p, at = place(x.points, cut, comp, def);
    const two = l => (l.length > 1 ? l : [l[0].slice(), l[0].slice()]);
    const one = two(tidy(x.points.slice(0, at.seg + 1).concat([at.pin]))), rest = two(tidy([at.pout].concat(x.points.slice(at.seg + 1))));
    const len = l => l.reduce((n, q, i) => (i ? n + dist(l[i - 1], q) : 0), 0), arrow = x.arrow || 'none', first = len(one) >= len(rest);
    const a = Object.assign({}, x, { points: one, to: { item: cut.comp, port: cut.inPort }, arrow: arrow === 'start' || arrow === 'both' ? 'start' : arrow === 'mid' && first ? 'mid' : 'none', labelPos: null });
    const b = Object.assign(PID.clone(x), { id: cut.piece, points: rest, from: { item: cut.comp, port: cut.outPort }, to: x.to, arrow: arrow === 'end' || arrow === 'both' ? 'end' : arrow === 'mid' && !first ? 'mid' : 'none', locked: false, labelPos: null });
    const out = [a, b].map(q => (back ? flip(q) : q));
    if (like) out.forEach((q, i) => { if (isLine(like[i]) && same(tidy(like[i].points), q.points)) q.points = like[i].points; });
    moveTees(V, p.id, cut.piece, pt => nearest(rest, pt).d < nearest(one, pt).d - 1e-4);
    V.at.set(p.id, out[0]);
    put(V, out[1], p.id);
    if (V.turned.has(p.id)) V.turned.add(cut.piece);
    return { next: { id: cut.piece, root: back ? 'to' : 'from' }, spot: { comp: cut.comp, a: p.id, b: cut.piece, pin: at.pin, pout: at.pout, was: comp, stand: at.stand } };
  }

  /** Make the cuts of each side in the two other versions as well (after straight). moved = [ids that M has moved, ids that T has moved]: a component in
   *  a line that has followed something is added. -> places where a component has to stand when the route of the other side stays. */
  function replay(B, M, T, moved) {
    const spots = [];
    for (const id of B.ids.slice()) {
      const b = B.at.get(id), sides = [M, T];
      if (![b, M.at.get(id), T.at.get(id)].every(isLine)) continue;
      const cuts = sides.map(S => (S.at.get(id) === b ? [] : cutsOf(S, B, id)));
      if (!cuts[0].length && !cuts[1].length) continue;
      cuts.forEach((l, i) => l.forEach(c => { c.side = i; c.run = nearest(b.points, [(c.pin[0] + c.pout[0]) / 2, (c.pin[1] + c.pout[1]) / 2]).run; }));
      const [m, t] = cuts.map(l => l.slice()), all = []; // along the line; each side keeps its own order
      while (m.length || t.length) all.push((!t.length || (m.length && (m[0].run < t[0].run || (m[0].run === t[0].run && m[0].comp < t[0].comp))) ? m : t).shift());
      sides.forEach((S, i) => { if (ENDS.some(e => b[e] && (moved[i].has(b[e].item) || moved[i].has(`${b[e].item} ${b[e].port}`)))) all.forEach(c => moved[i].add(c.comp)); });
      const made = all.map(c => [c, sides[c.side].at.get(c.comp)]);
      for (const V of [B, M, T]) {
        let cur = { id, root: 'from' };
        for (const [c, comp] of made) {
          if (V === sides[c.side]) { cur = { id: c.piece, root: 'from' }; continue; }
          const S = sides[c.side], r = cutAt(V, cur, c, comp, defOf(S, comp), V === B ? [S.at.get(cur.id), S.at.get(c.piece)] : null);
          if (V !== B) spots.push(r.spot);
          cur = r.next;
        }
      }
    }
    return spots;
  }
  /** After the merge: when both pieces run as they do on the side that did not have the component, it stands in that line. And a line
   *  that one side has reversed runs the other way. */
  function settle(list, spots, sides) {
    const at = new Map(list.map(i => [i.id, i]));
    const ends = (id, comp, pt) => { const p = at.get(id); return isLine(p) && ENDS.some(e => p[e] && p[e].item === comp && dist(tip(p, e), pt) <= EXACT); };
    let n = 0;
    for (const s of spots) {
      const c = at.get(s.comp);
      if (!s.stand || !c || ['x', 'y', 'rot'].some(k => (+c[k] || 0) !== (+s.was[k] || 0)) || !ends(s.a, s.comp, s.pin) || !ends(s.b, s.comp, s.pout)) continue;
      at.set(c.id, Object.assign({}, c, s.stand)); n++;
    }
    for (const V of new Set([].concat(...sides.map(S => Array.from(S.turned))))) if (isLine(at.get(V))) { at.set(V, reverse(at.get(V))); n++; }
    return n ? list.map(i => at.get(i.id)) : list;
  }

  PID.MergeLines = { book, items, restore, hang, pair, join, takeOut, joined, onlySecond, unjoin, relink, chain, whole, straight, replay, settle, nearest };
})(window.PID);
