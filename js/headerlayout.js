/* P&ID Designer - header layout: keeps the headers (manifolds) on one piece of equipment clear of each other.
 *
 * All headers on one side of an item are placed together. For each one the side it runs to, its height and, when room
 * is short, its flange spacing are chosen so that its pipe, its flanges and whatever stands on them (valves, gauges,
 * hoppers) do not overlap another header, a neighbouring nozzle or other equipment. Works in the item's local units:
 * "a" = along the side, "o" = outwards from the equipment.
 */
(function () {
  'use strict';
  const PID = window.PID;
  const VEC = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  const MAX_H = 300, ROOM = 34;       // highest header; room kept above a free flange for a valve (world units)
  const keyOf = n => n.port || n.id;
  const hit = (p, q, pad) => p[0] < q[1] + pad && q[0] < p[1] + pad && p[2] < q[3] + pad && q[2] < p[3] + pad;

  /** World box [x0, y0, x1, y1] of an item's tag text, or null. */
  function labelBox(c, def) {
    const L = PID.Model.componentLabel(c, def);
    if (!L || !L.box) return null;
    return [L.box.x, L.box.y, L.box.x + L.box.w, L.box.y + L.box.h];
  }

  /** Fittings standing in line on a connection: ids, or [] when it leads straight to other equipment. */
  function standing(d, id, portId) {
    const S = PID.Symbols, w = S.port(d.get(id), portId, d.symbolDef(d.get(id)));
    const out = new Set(), lines = new Set();
    if (!w) return out;
    const vert = w.dir === 'N' || w.dir === 'S';
    const on = e => e && e.item === id && e.port === portId;
    const queue = d.connectedPipes(id).filter(p => on(p.from) || on(p.to));
    while (queue.length && out.size < 8) {
      const p = queue.pop();
      if (lines.has(p.id)) continue;
      lines.add(p.id);
      for (const e of [p.from, p.to]) {
        const c = e && e.item !== id && !out.has(e.item) && d.get(e.item);
        if (!c || c.type !== 'component') continue;
        const cd = d.symbolDef(c), base = S.baseOf(cd) || cd;
        if ((cd.equipment && base.id !== 'bin.hopper') || (vert ? Math.abs(c.x - w.x) : Math.abs(c.y - w.y)) > 20) continue;
        out.add(c.id);
        queue.push(...d.connectedPipes(c.id));
      }
    }
    return out;
  }

  /** Everything the placing of one side needs: obstacles, and the headers with the room each connection takes. */
  function scene(d, id, dir) {
    const S = PID.Symbols, it = d.get(id), def = d.symbolDef(it), sc = +it.scale || 1;
    const v = VEC[dir], ux = Math.abs(v[1]), uy = Math.abs(v[0]);
    const inv = PID.Geom.invert(PID.Geom.itemMatrix(it, def));
    const box = b => {                 // world box -> [a0, a1, o0, o1]
      const q = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map(c => PID.Geom.apply(inv, c[0], c[1]));
      const a = q.map(c => c.x * ux + c.y * uy), o = q.map(c => c.x * v[0] + c.y * v[1]);
      return [Math.min(...a), Math.max(...a), Math.min(...o), Math.max(...o)];
    };
    const itemBox = c => { const b = S.bboxWorld(c, d.symbolDef(c)); return box([b.x, b.y, b.x + b.w, b.y + b.h]); };
    const all = S.itemNozzles(it);
    const heads = [], carried = new Set(), ownPipes = new Set();
    for (const n of all) {
      const g = S.hasHeader(n) && S.nozzleGeom(n, def);
      if (!g || g.dir !== dir) continue;
      const a = g.px * ux + g.py * uy, o = g.px * v[0] + g.py * v[1];
      const cur = S.headerGeom(n, def), ports = S.portsWorld(it, def);
      const room = b => {              // half width along the side and reach beyond the flange, from what stands there
        const ids = standing(d, id, b.id), w = ports.find(p => p.id === b.id);
        let half = 6.5 / sc, reach = ROOM / sc, used = false;
        const tags = [];
        if (w && ids.size) {
          const lp = PID.Geom.apply(inv, w.x, w.y), pa = lp.x * ux + lp.y * uy, po = lp.x * v[0] + lp.y * v[1];
          reach = 0; used = true;
          for (const c of ids) {
            carried.add(c);
            const q = itemBox(d.get(c));
            const L = b !== n.header.end && labelBox(d.get(c), d.symbolDef(d.get(c))), t = L && box(L);
            if (t) tags.push([t[0] - pa, t[1] - pa, t[2] - po, t[3] - po]);      // from the flange
            half = Math.max(half, q[1] - pa, pa - q[0]); reach = Math.max(reach, q[3] - po + (labelBox(d.get(c), d.symbolDef(d.get(c))) ? 17 / sc : 0));   // its tag can go on top
            if (b === n.header.end) { half = Math.max(half, q[1] - pa, pa - q[0]); reach = Math.max(6, (q[3] - q[2]) / 2); }
          }
        }
        return { half, reach, used, tags };
      };
      for (const b of S.headerConns(n)) for (const p of d.connectedPipes(id)) {
        if ([p.from, p.to].some(e => e && e.item === id && e.port === b.id)) ownPipes.add(p.id);
      }
      heads.push({ n, a, o, cur, rooms: n.header.branches.map(room), end: n.header.end ? room(n.header.end) : null });
    }
    // obstacles
    const hard = [], soft = [];
    const own = new Set(heads.map(h => keyOf(h.n)));
    const stub = (key, x, y) => { const a = x * ux + y * uy, o = x * v[0] + y * v[1]; hard.push([a - 3.6, a + 3.6, o - 60, o]); };
    for (const p of def.ports || []) if (p.dir === dir && !own.has(p.id)) stub(p.id, +p.x, +p.y);
    for (const n of all) if (!n.port && !own.has(n.id)) { const g = S.nozzleGeom(n, def); if (g && g.dir === dir) stub(n.id, g.px, g.py); }
    for (const c of d.components()) {
      if (c.id === id || carried.has(c.id)) continue;
      hard.push(itemBox(c));
      const L = labelBox(c, d.symbolDef(c));
      if (L) hard.push(box(L));
    }
    for (const p of d.pipes()) {
      if (ownPipes.has(p.id) || (p.from && carried.has(p.from.item)) || (p.to && carried.has(p.to.item))) continue;
      for (let i = 1; i < p.points.length; i++) {
        const [q, r] = [p.points[i - 1], p.points[i]];
        soft.push(box([Math.min(q[0], r[0]), Math.min(q[1], r[1]), Math.max(q[0], r[0]), Math.max(q[1], r[1])]));
      }
    }
    // outer edge of the drawn symbol on this side
    const edge = dir === 'N' ? 0 : dir === 'W' ? 0 : dir === 'S' ? +def.h : +def.w;
    const sheet = d.sheet && d.sheet.width ? box([20, 20, d.sheet.width - 20, d.sheet.height - 20]) : null;
    return { heads, hard, soft, edge, sheet, mid: (ux ? +def.w : +def.h) / 2, sc };
  }

  /** The room a header takes with configuration c = {side, height, spacing}: [a0, a1, o0, o1] boxes, or null when its
   *  own fittings would touch each other. */
  function boxesOf(h, c, tags) {
    const k = h.rooms.length, sp = c.spacing, line = h.o + c.height, out = [];
    const at = i => h.a + (c.side === 'center' ? (i - (k - 1) / 2) * sp : c.side === 'left' ? (i - k) * sp : (i + 1) * sp);
    for (let i = 1; i < k; i++) if (h.rooms[i - 1].half + h.rooms[i].half + 1 > sp) return null;
    const sg = c.side === 'left' ? -1 : 1, far = c.side === 'center' ? (k - 1) * sp / 2 + 5 : sg * (k * sp + 8);
    const x0 = c.side === 'center' ? -far : 0;
    out.push([h.a - 1, h.a + 1, h.o, line]);                                                                 // riser
    out.push([h.a + Math.min(x0, far), h.a + Math.max(x0, far), line - 1.5, line + 1.5]);                     // header pipe
    h.rooms.forEach((r, i) => out.push([at(i) - r.half, at(i) + r.half, line, line + 14 + r.reach]));
    if (tags) h.rooms.forEach((r, i) => r.tags.forEach(t => out.push([at(i) + t[0], at(i) + t[1], line + 14 + t[2], line + 14 + t[3]])));
    if (h.end) {
      const e = h.a + far + sg * 8, w = h.end.used ? h.end.half : 0;
      out.push([Math.min(h.a + far, e + sg * w), Math.max(h.a + far, e + sg * w), line - 6, line + 6]);
    }
    return out;
  }
  const configOf = h => ({ side: h.cur.side, height: h.cur.height, spacing: +h.n.header.spacing || 20 });
  const PAD = 1.5;
  const clear = (bs, others) => !bs.some(b => others.some(q => hit(b, q, PAD)));

  const dirsOf = (d, id) => {
    const it = d.get(id), def = it && d.symbolDef(it), S = PID.Symbols;
    return it ? [...new Set(S.itemNozzles(it).filter(S.hasHeader).map(n => (S.nozzleGeom(n, def) || {}).dir).filter(Boolean))] : [];
  };

  /** True when a header of this item overlaps another one, a nozzle or other equipment. */
  function clash(d, id) {
    return dirsOf(d, id).some(dir => {
      const s = scene(d, id, dir), done = [];
      return s.heads.some(h => {
        const b = boxesOf(h, configOf(h), true);
        const bad = !b || !clear(b, s.hard) || !clear(b, done);
        if (b) done.push(...b);
        return bad;
      });
    });
  }

  function options(h, s, tags) {
    const cur = configOf(h), out = [], outward = h.a < s.mid ? 'left' : 'right';
    const sps = [...new Set([cur.spacing, 20, 18, 16, 24, 28])].filter(v => v <= Math.max(28, cur.spacing));
    const add = (side, height, spacing) => {
      const c = { side, height, spacing }, bs = boxesOf(h, c, tags);
      if (!bs) return;
      if (s.sheet && bs.some(b => b[0] < s.sheet[0] || b[1] > s.sheet[1] || b[3] > s.sheet[3])) return;
      if (!clear(bs, s.hard)) return;
      const same = side === cur.side && height === cur.height && spacing === cur.spacing;
      const cross = s.soft.filter(q => bs.some(b => hit(b, q, 0))).length;
      out.push({ c, bs, cost: height + (side === outward ? 0 : side === 'center' ? 6 : 14) + Math.abs(spacing - cur.spacing) * 2 + cross * 60 + (same ? 0 : 8) });
    };
    // a centred header has no good place for a connection at its end
    for (const side of h.end && cur.side !== 'center' ? ['left', 'right'] : ['left', 'center', 'right']) for (const sp of sps) {
      const min = Math.max(side === 'center' ? 10 : 24, Math.ceil(s.edge - h.o + 4));
      for (let y = min; y <= MAX_H; y += 4) add(side, y, sp);
    }
    add(cur.side, cur.height, cur.spacing);
    return out.sort((p, q) => p.cost - q.cost);
  }

  function orders(n) {
    if (n > 5) { const base = [...Array(n).keys()]; return base.map(i => base.slice(i).concat(base.slice(0, i))).concat([base.slice().reverse()]); }
    const out = [];
    (function rec(a, rest) { if (!rest.length) out.push(a); rest.forEach((v, i) => rec(a.concat(v), rest.filter((_, j) => j !== i))); })([], [...Array(n).keys()]);
    return out;
  }

  /** New nozzle list with every header placed clear of the others: {nozzles, ok, changed}. ok = false when a side has no
   *  room for all of its headers (that side is left as it was). */
  function plan(d, id) {
    const nozzles = PID.clone(d.get(id).nozzles || []);
    let ok = true, changed = false;
    for (const dir of dirsOf(d, id)) {
      const s = scene(d, id, dir);
      let best = null;
      // tags where they are now stay readable too; when that leaves no room, placeTags moves them afterwards
      for (const tags of [true, false]) {
        if (best) break;
        const opts = s.heads.map(h => options(h, s, tags));
        for (const ord of orders(s.heads.length)) {
          const done = [], pick = [];
          let cost = 0;
          for (const i of ord) {
            // the nozzles of the headers still to be placed stay free as well
            const wait = s.heads.filter((h, j) => j !== i && pick[j] === undefined).map(h => [h.a - 3.6, h.a + 3.6, h.o - 10, h.o + 4]);
            const o = opts[i].find(q => clear(q.bs, done) && clear(q.bs, wait));
            if (!o) { cost = Infinity; break; }
            pick[i] = o.c; done.push(...o.bs); cost += o.cost;
            if (best && cost >= best.cost) break;
          }
          if (cost < (best ? best.cost : Infinity)) best = { cost, pick };
        }
      }
      if (!best) { ok = false; continue; }
      s.heads.forEach((h, i) => {
        const n = nozzles.find(x => keyOf(x) === keyOf(h.n)), c = best.pick[i], was = configOf(h);
        if (c.side === was.side && c.height === was.height && c.spacing === was.spacing) return;
        changed = true;
        n.header.height = c.height; n.header.spacing = c.spacing;
        if (c.side === 'center') delete n.header.side; else n.header.side = c.side;
      });
    }
    return { nozzles, ok, changed };
  }

  /** Put tags of the fittings standing on headers where they cover nothing. */
  function placeTags(d, id) {
    const S = PID.Symbols, it = d.get(id), mine = new Set();
    S.itemNozzles(it).filter(S.hasHeader).forEach(n => S.headerConns(n).forEach(b => standing(d, id, b.id).forEach(c => mine.add(c))));
    const over = (b, q) => b[0] - 2 < q[2] && q[0] < b[2] + 2 && b[1] < q[3] && q[1] < b[3];
    // the header pipes and their connections
    const def0 = d.symbolDef(it), m = PID.Geom.itemMatrix(it, def0), pipes = [];
    const seg = (x1, y1, x2, y2, w) => { const p = PID.Geom.apply(m, x1, y1), q = PID.Geom.apply(m, x2, y2); pipes.push([Math.min(p.x, q.x) - w, Math.min(p.y, q.y) - w, Math.max(p.x, q.x) + w, Math.max(p.y, q.y) + w]); };
    for (const n of S.itemNozzles(it).filter(S.hasHeader)) {
      const H = S.headerGeom(n, def0);
      if (!H) continue;
      seg(H.g.px, H.g.py, H.cx, H.cy, 1);
      seg(H.cx + H.ux * H.a, H.cy + H.uy * H.a, H.cx + H.ux * H.z, H.cy + H.uy * H.z, 1.5);
      for (const q of H.branches.concat(H.end ? [H.end] : [])) seg(q.sx, q.sy, q.px, q.py, 3.6);
    }
    const wb = c => { const b = S.bboxWorld(c, d.symbolDef(c)); return [b.x, b.y, b.x + b.w, b.y + b.h]; };
    for (const cid of mine) {
      const c = d.get(cid), def = d.symbolDef(c);
      if (!labelBox(c, def)) continue;
      const others = d.components().filter(q => q.id !== cid && q.id !== id);
      const blocks = others.map(wb).concat(others.map(q => labelBox(q, d.symbolDef(q))).filter(Boolean), pipes);
      for (const p of d.pipes()) for (let i = 1; i < p.points.length; i++) {
        const [q, r] = [p.points[i - 1], p.points[i]];
        blocks.push([Math.min(q[0], r[0]) - 1, Math.min(q[1], r[1]) - 1, Math.max(q[0], r[0]) + 1, Math.max(q[1], r[1]) + 1]);
      }
      const now = c.labelPos || def.labelPos || 'bottom';
      const at = (labelPos, labelDx, labelDy) => ({ labelPos, labelDx, labelDy }), dx = +c.labelDx || 0, dy = +c.labelDy || 0;
      const tries = [at(now, dx, dy), at('top', 0, 0), at('left', 0, 0), at('right', 0, 0)];
      for (const y of [0, -12, -24]) for (const x of [6, -6, 12, -12, 18, -18]) tries.push(at('top', x, y));
      const good = tries.find(t => { const b = labelBox(Object.assign({}, c, t), def); return b && !blocks.some(q => over(b, q)); });
      if (good && good !== tries[0]) d.update(cid, good);
    }
  }

  /** Ids of everything standing on the headers of an item. own: only what is not connected to anything else. */
  function fittings(d, id, own) {
    const S = PID.Symbols, it = d.get(id), out = new Set();
    if (!it || !Array.isArray(it.nozzles)) return out;
    S.itemNozzles(it).filter(S.hasHeader).forEach(n => S.headerConns(n).forEach(b => {
      const on = standing(d, id, b.id);
      const only = [...on].every(c => d.connectedPipes(c).every(p => [p.from, p.to].every(e => !e || e.item === id || on.has(e.item))));
      if (!own || only) on.forEach(c => out.add(c));
    }));
    return out;
  }

  PID.HeaderLayout = { fittings, clash, plan, placeTags, standing, MAX_H };
})();
