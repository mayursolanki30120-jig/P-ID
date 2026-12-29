/* P&ID Designer — render.js (foundation)
 * Pure model -> SVG rendering of drawing items (components, pipes, text, shapes, blocks), line-jump computation and
 * an incremental renderer that keeps an SVG layer in sync with a PID.Doc. See ARCHITECTURE.md §4.
 *
 * Item groups: <g class="item item-<type>" data-id="<id>" color="<item.color|#000>"> — untransformed, so getBBox()
 * is in world units. Only the item group carries data-id. Interactive hit helpers have class "hit" and are left
 * out of static (export) renders unless {hit:true}.
 */
(function (PID) {
  'use strict';

  const S = PID.svg;
  const G = PID.Geom;
  const f = PID.fmt;
  const FONT = PID.Symbols.FONT;
  const PAPER = '#ffffff';
  const INK = '#000000';
  const XML_NS = 'http://www.w3.org/XML/1998/namespace';

  const JUMP_R = 5;        // semicircular hop radius
  const JUMP_GAP = 6;      // total gap length in 'gap' mode
  const JUMP_CLEAR = 6;    // crossings closer than this to a segment end are ignored
  const CROSS_CLEAR = 8;   // automatic pipe labels keep this distance from crossing pipes
  const HIT_W = 12;        // pipe hit stroke width
  const LABEL_SIZE = 10;   // component label font size
  const PIPE_LABEL_SIZE = 9;

  const live = [];        // live attach() renderers, most recent last (backs Render.elementFor / Render.bbox)
  const byLayer = new WeakMap(); // layer <g> -> its live Renderer

  /* ================================================================================================================
   * Helpers
   * ============================================================================================================== */

  function itemGroup(item, extra) {
    const cls = ['item', `item-${item.type}`];
    if (extra) cls.push(extra);
    if (item.locked) cls.push('locked');
    return S('g', { class: cls.join(' '), 'data-id': item.id, color: item.color || INK });
  }

  function defFor(item, doc) {
    if (doc && typeof doc.symbolDef === 'function') return doc.symbolDef(item);
    return PID.Symbols.get(item.symbol) || PID.Symbols.missing(item.symbol);
  }

  /** Text with a white halo behind the glyphs (keeps labels legible over lines). */
  function haloText(attrs, haloWidth) {
    return S('text', Object.assign({
      'font-family': FONT, fill: 'currentColor', stroke: PAPER, 'stroke-width': haloWidth,
      'stroke-linejoin': 'round', 'paint-order': 'stroke',
    }, attrs));
  }

  /** Baseline of line i in a block whose top is `top` (visually centred caps). */
  const baseline = (top, i, lh, size) => top + (i + 0.5) * lh + size * 0.36;

  function preserveSpace(el) {
    el.setAttributeNS(XML_NS, 'xml:space', 'preserve');
    el.style.whiteSpace = 'pre';
  }

  const toPts = pts => (pts || []).map(p => [+(Array.isArray(p) ? p[0] : p.x) || 0, +(Array.isArray(p) ? p[1] : p.y) || 0]);
  const polyD = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${f(p[0])} ${f(p[1])}`).join('');

  /* ================================================================================================================
   * Components
   * ============================================================================================================== */

  /** True for instrument symbols that look the same rotated by 90° (square box, port set symmetric about the
   *  centre): those are always rendered upright. Cached per definition object. */
  const uprightCache = new WeakMap();
  function uprightSymbol(def) {
    if (!def || !def.instrument || def.missing) return false;
    if (uprightCache.has(def)) return uprightCache.get(def);
    const cx = def.w / 2, cy = def.h / 2;
    const key = (x, y) => `${Math.round(x)},${Math.round(y)}`;
    const ports = def.ports || [];
    const set = new Set(ports.map(p => key(p.x - cx, p.y - cy)));
    const ok = Math.abs(def.w - def.h) < 0.01 && ports.every(p => set.has(key(-(p.y - cy), p.x - cx)) && set.has(key(-(p.x - cx), p.y - cy)));
    uprightCache.set(def, ok);
    return ok;
  }

  function buildComponent(item, doc, opts = {}) {
    const def = defFor(item, doc);
    const g = itemGroup(item, def.missing ? 'missing' : '');
    if (opts.hit !== false) {
      const b = G.expandBox(PID.Symbols.bboxWorld(item, def), 2);
      g.appendChild(S('rect', { class: 'hit', x: b.x, y: b.y, width: b.w, height: b.h, fill: 'transparent', stroke: 'none' }));
    }
    // Instrument bubbles are drawn upright whatever their rotation/flip (ISA-5.1: function letters above the loop
    // number, location line horizontal). Only for symmetric bubbles, so ports and bbox stay exactly where the
    // rotated geometry puts them.
    const shown = uprightSymbol(def) && (item.rot || item.flipX || item.flipY) ? Object.assign({}, item, { rot: 0, flipX: false, flipY: false }) : item;
    const sym = S('g', { class: 'sym', transform: G.toSVG(G.itemMatrix(shown, def)) });
    try {
      PID.Symbols.renderInto(sym, def, { props: item.props, tag: item.tag, item: shown });
    } catch (e) {
      console.error(`[PID.Render] symbol "${item.symbol}" failed to render:`, e);
    }
    g.appendChild(sym);
    // nozzle sizes (25NB …): upright whatever the rotation, beside the nozzle like on a P&ID sheet
    if (item.nozzles && PID.Symbols.nozzleLabels) {
      const NS = 7;   // world font size
      const m = G.itemMatrix(item, def);
      for (const lb of PID.Symbols.nozzleLabels(item, def)) {
        const w = G.apply(m, lb.x, lb.y);
        const dir = G.rotateDir(lb.dir, item);
        let a;
        if (dir === 'N') a = { x: w.x + 2 + NS * 0.8 + (lb.off || 0), y: w.y + (lb.off ? -2 : 1), rot: -90, anchor: 'start' };        // up beside the pipe
        else if (dir === 'S') a = { x: w.x + 2 + NS * 0.8, y: w.y - 1, rot: -90, anchor: 'end' };     // down beside the pipe
        else if (lb.below) a = { x: w.x, y: w.y + NS + 3, rot: 0, anchor: dir === 'W' ? 'end' : 'start' };
        else if (dir === 'E') a = { x: w.x + 1, y: w.y - 2.5, rot: 0, anchor: 'start' };
        else a = { x: w.x - 1, y: w.y - 2.5, rot: 0, anchor: 'end' };
        const t = haloText({ class: 'nozzle-size', 'data-role': 'nozzle-size', x: f(a.x), y: f(a.y), 'font-size': NS, 'text-anchor': a.anchor,
          transform: a.rot ? `rotate(${a.rot} ${f(a.x)} ${f(a.y)})` : null }, 2);
        t.textContent = lb.text;
        g.appendChild(t);
      }
    }
    const L = PID.Model.componentLabel(item, def);
    if (L) {
      const t = haloText({ class: 'label', 'data-role': 'label', x: L.x, 'font-size': L.size, 'text-anchor': L.anchor }, 2.5);
      L.lines.forEach((ln, i) => t.appendChild(S('tspan', { x: L.x, y: baseline(L.y, i, L.lineHeight, L.size), text: ln })));
      g.appendChild(t);
    }
    return g;
  }

  /* ================================================================================================================
   * Pipes
   * ============================================================================================================== */

  /** Path data of an orthogonal/any polyline with line jumps on horizontal segments. */
  function pathWithJumps(pts, jumps, mode) {
    if (!jumps || !jumps.length || mode === 'none' || !mode) return polyD(pts);
    const bySeg = new Map();
    for (const j of jumps) {
      if (!bySeg.has(j.seg)) bySeg.set(j.seg, []);
      bySeg.get(j.seg).push(j.x);
    }
    let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const xs = bySeg.get(i - 1);
      if (xs && Math.abs(ay - by) < 1e-6 && Math.abs(bx - ax) > 1e-6) {
        const dir = bx > ax ? 1 : -1;
        const half = mode === 'gap' ? JUMP_GAP / 2 : JUMP_R;
        const list = xs.filter(x => (x - ax) * dir > half + 0.5 && (bx - x) * dir > half + 0.5).sort((p, q) => (p - q) * dir);
        // merge crossings that are too close for separate hops into one wider hop
        const clusters = [];
        for (const x of list) {
          const last = clusters[clusters.length - 1];
          if (last && (x - last.x1) * dir < 2 * half + 2) last.x1 = x;
          else clusters.push({ x0: x, x1: x });
        }
        for (const c of clusters) {
          const s = c.x0 - dir * half, e = c.x1 + dir * half;
          d += `L${f(s)} ${f(ay)}`;
          if (mode === 'gap') d += `M${f(e)} ${f(ay)}`;
          else {
            const rx = Math.abs(e - s) / 2;
            d += `A${f(rx)} ${f(JUMP_R)} 0 0 ${dir > 0 ? 1 : 0} ${f(e)} ${f(ay)}`;
          }
        }
      }
      d += `L${f(bx)} ${f(by)}`;
    }
    return d;
  }

  /** Filled arrow head polygon points with the tip at (tx,ty) pointing along unit vector (ux,uy). */
  function arrowHead(tx, ty, ux, uy, len) {
    const hw = len * 0.36;
    const bx = tx - ux * len, by = ty - uy * len;
    return S('path', {
      d: `M${f(tx)} ${f(ty)}L${f(bx - uy * hw)} ${f(by + ux * hw)}L${f(bx + uy * hw)} ${f(by - ux * hw)}Z`,
      fill: 'currentColor', stroke: 'currentColor', 'stroke-width': 0.4, 'stroke-linejoin': 'miter',
    });
  }

  function unit(a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    return L > 1e-9 ? { x: dx / L, y: dy / L, len: L } : null;
  }

  /** Readable text angle in [-90, 90): vertical runs read bottom-to-top. */
  const readableAngle = a => ((((a + 90) % 180) + 180) % 180) - 90;

  /** Anchor of a pipe label: {x, y, angle, seg}. A numeric labelPos is a fraction of the total length. Automatic
   *  placement (labelPos null) puts the label in the middle of the widest stretch of a segment that is free of
   *  crossing pipes and arrow heads, preferring the longest segment on which the label fits.
   *  opts: {crossings: [{seg, x, y}], textWidth, endGap: [atStart, atEnd]} (all optional). */
  function pipeLabelAnchor(pipe, pts, opts = {}) {
    pts = toPts(pts);
    if (pts.length < 2) return null;
    const lp = pipe.labelPos;
    if (lp !== null && lp !== undefined && lp !== '' && isFinite(+lp)) {
      const p = G.pointAtLength(pts, G.polylineLength(pts) * PID.clamp(+lp, 0, 1));
      return { x: p.x, y: p.y, angle: p.angle, seg: p.seg };
    }
    const cross = opts.crossings || [];
    const need = (+opts.textWidth || 0) + 8;
    const endGap = opts.endGap || [0, 0];
    let best = null;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 1e-6) continue;
      const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
      const lo = i === 1 ? endGap[0] : 0, hi = L - (i === pts.length - 1 ? endGap[1] : 0);
      const ts = cross.filter(c => c.seg === i - 1).map(c => (c.x - a[0]) * ux + (c.y - a[1]) * uy).sort((p, q) => p - q);
      let gap = null, from = lo;
      for (const t of ts.concat(Infinity)) {
        const to = t === Infinity ? hi : t - CROSS_CLEAR;
        if (!gap || to - from > gap.len) gap = { mid: (from + to) / 2, len: to - from };
        if (t !== Infinity) from = Math.max(from, t + CROSS_CLEAR);
      }
      const score = gap.len >= need ? 1e6 + L : gap.len;
      if (!best || score > best.score + 1e-9) {
        const t = PID.clamp(gap.mid, 0, L);
        best = { score, x: a[0] + ux * t, y: a[1] + uy * t, angle: Math.atan2(uy, ux) * 180 / Math.PI, seg: i - 1 };
      }
    }
    if (!best) return null;
    return { x: best.x, y: best.y, angle: best.angle, seg: best.seg };
  }

  /** opts: {jumps: [{seg,x,y}], jumpMode: 'arc'|'gap'|'none', hit: bool} */
  function buildPipe(pipe, opts = {}) {
    const lt = PID.LineTypes.get(pipe.lineType);
    const w = +pipe.width > 0 ? +pipe.width : lt.width;
    const g = itemGroup(pipe, `lt-${PID.LineTypes[pipe.lineType] ? pipe.lineType : 'process'}`);
    const pts = toPts(pipe.points);
    if (pts.length < 2) return g;

    if (opts.hit !== false) {
      g.appendChild(S('path', {
        class: 'hit', d: polyD(pts), fill: 'none', stroke: 'transparent', 'stroke-width': HIT_W,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'stroke',
      }));
    }

    // arrow heads sit ON the pipe ends and point outwards: 'end' = tip at the last point (flow in point order),
    // 'start' = tip at the first point (flow against point order), 'both' = bidirectional, 'mid' = flow arrow at
    // the middle of the longest segment pointing in point order.
    const arrow = pipe.arrow || 'none';
    const aLen = 7.5 + 1.8 * Math.min(w, 4);
    const heads = [];
    const linePts = pts.map(p => p.slice());
    const n = pts.length;
    if (arrow === 'end' || arrow === 'both') {
      const u = unit(pts[n - 2], pts[n - 1]);
      if (u) {
        heads.push(arrowHead(pts[n - 1][0], pts[n - 1][1], u.x, u.y, aLen));
        // end the stroke inside the head so it stays pointed (a 2-point 'both' pipe trims each end by at most 1/4)
        const trim = Math.min(aLen * 0.6, u.len * (n === 2 && arrow === 'both' ? 0.25 : 0.5));
        linePts[n - 1] = [pts[n - 1][0] - u.x * trim, pts[n - 1][1] - u.y * trim];
      }
    }
    if (arrow === 'start' || arrow === 'both') {
      const u = unit(pts[1], pts[0]);
      if (u) {
        heads.push(arrowHead(pts[0][0], pts[0][1], u.x, u.y, aLen));
        const trim = Math.min(aLen * 0.6, u.len * (n === 2 && arrow === 'both' ? 0.25 : 0.5));
        linePts[0] = [pts[0][0] - u.x * trim, pts[0][1] - u.y * trim];
      }
    }
    const avoid = (opts.jumps || []).map(j => ({ x: j.x, y: j.y, r: 11 }));
    let midArrow = null;
    if (arrow === 'mid') {
      const s = G.longestSegment(pts);
      const u = s && unit([s.a.x, s.a.y], [s.b.x, s.b.y]);
      if (u) {
        const mx = (s.a.x + s.b.x) / 2, my = (s.a.y + s.b.y) / 2;
        heads.push(arrowHead(mx + u.x * aLen / 2, my + u.y * aLen / 2, u.x, u.y, aLen));
        avoid.push({ x: mx, y: my, r: aLen / 2 + 7 });
        midArrow = { seg: s.i, x: mx, y: my };
      }
    }

    // main line
    const mode = opts.jumpMode || 'arc';
    let d;
    if (lt.deco === 'wave') d = PID.LineTypes.decorate(linePts, lt, { width: w }).wave || polyD(linePts);
    else d = pathWithJumps(linePts, opts.jumps, mode);
    g.appendChild(S('path', {
      class: 'line', d, fill: 'none', stroke: 'currentColor', 'stroke-width': w,
      'stroke-dasharray': lt.dash || null, 'stroke-linecap': 'butt',
      'stroke-linejoin': lt.deco === 'wave' ? 'round' : 'miter', 'stroke-miterlimit': 4,
    }));

    // decorations
    if (lt.deco && lt.deco !== 'wave') {
      const deco = PID.LineTypes.decorate(pts, lt, { width: w, avoid });
      const dg = S('g', { class: 'deco' });
      if (deco.strokes) dg.appendChild(S('path', { d: deco.strokes, fill: 'none', stroke: 'currentColor', 'stroke-width': Math.max(0.8, w), 'stroke-linecap': 'round' }));
      if (deco.fills) dg.appendChild(S('path', { d: deco.fills, fill: 'currentColor', stroke: 'none' }));
      for (const r of deco.rings) dg.appendChild(S('circle', { cx: r.x, cy: r.y, r: r.r, fill: PAPER, stroke: 'currentColor', 'stroke-width': Math.max(0.8, w) }));
      if (dg.firstChild) g.appendChild(dg);
    }
    if (heads.length) g.appendChild(S('g', { class: 'arrows' }, heads));

    // label (line number)
    if (pipe.showLabel !== false && pipe.lineNo) {
      const tw = PID.textWidth(String(pipe.lineNo), PIPE_LABEL_SIZE);
      const obstacles = (opts.crossings || []).concat(midArrow ? [midArrow] : []);
      // opts.labelAt: position chosen by PID.LabelLayout (js/quality.js) for automatic labels, clear of other items
      const autoAt = opts.labelAt && (pipe.labelPos === null || pipe.labelPos === undefined || pipe.labelPos === '') ? opts.labelAt : null;
      const a = autoAt || pipeLabelAnchor(pipe, pts, {
        crossings: obstacles, textWidth: tw,
        endGap: [arrow === 'start' || arrow === 'both' ? aLen : 0, arrow === 'end' || arrow === 'both' ? aLen : 0],
      });
      if (a) {
        const ang = readableAngle(a.angle);
        const half = tw / 2 + JUMP_R + 3;
        const near = list => list.some(j => j.seg === a.seg && Math.hypot(j.x - a.x, j.y - a.y) < half);
        let off = w / 2 + 3 + (lt.deco ? 3.5 : 0); // clear of decorations / wave amplitude
        if (midArrow && near([midArrow])) off = Math.max(off, aLen * 0.36 + 4); // clear of the mid arrow head
        // clear of line hops under the label (no free stretch was wide enough)
        if ((opts.jumpMode || 'arc') === 'arc' && opts.jumps && near(opts.jumps)) off = Math.max(off, JUMP_R + w / 2 + 4.5);
        const t = haloText({
          class: 'label', 'data-role': 'label', x: a.x, y: autoAt && autoAt.below ? a.y + off + 6.6 : a.y - off, 'font-size': PIPE_LABEL_SIZE, 'text-anchor': 'middle',
          transform: Math.abs(ang) > 1e-6 ? `rotate(${f(ang)} ${f(a.x)} ${f(a.y)})` : null, text: String(pipe.lineNo),
        }, 3);
        g.appendChild(t);
      }
    }
    return g;
  }

  /** Line jumps: where a horizontal segment of pipe A crosses a vertical segment of pipe B (A != B) more than 6 units
   *  away from the ends of both segments, A hops. Returns Map pipeId -> [{seg, x, y}] (sorted). Empty when
   *  doc.settings.lineJumps === 'none' unless opts.force. Wave (electromagnetic) lines never hop.
   *  The returned Map also carries `.crossings`: Map pipeId -> [{seg, x, y}] listing every orthogonal crossing on
   *  each pipe's own segments (both pipes of a crossing, any jump mode) — used to keep line labels off crossings. */
  function computeJumps(doc, opts = {}) {
    const out = new Map();
    const crossings = new Map();
    out.crossings = crossings;
    if (!doc) return out;
    const mode = doc.settings ? doc.settings.lineJumps : 'arc';
    const hops = mode !== 'none' || !!opts.force;
    const H = [], V = [];
    for (const p of doc.items) {
      if (opts.skip && opts.skip(p.id)) continue; // not drawn (hidden layer): no hop over it
      if (p.type !== 'pipe' || !p.points || p.points.length < 2) continue;
      const wave = PID.LineTypes.get(p.lineType).deco === 'wave';
      const pts = p.points;
      for (let i = 1; i < pts.length; i++) {
        const ax = +pts[i - 1][0], ay = +pts[i - 1][1], bx = +pts[i][0], by = +pts[i][1];
        if (Math.abs(ay - by) < 1e-6 && Math.abs(ax - bx) > 1e-6) {
          H.push({ id: p.id, seg: i - 1, y: ay, x0: Math.min(ax, bx), x1: Math.max(ax, bx), wave });
        } else if (Math.abs(ax - bx) < 1e-6 && Math.abs(ay - by) > 1e-6) {
          V.push({ id: p.id, seg: i - 1, x: ax, y0: Math.min(ay, by), y1: Math.max(ay, by) });
        }
      }
    }
    if (!H.length || !V.length) return out;
    V.sort((a, b) => a.x - b.x);
    const firstAtLeast = x => { let lo = 0, hi = V.length; while (lo < hi) { const m = (lo + hi) >> 1; if (V[m].x < x) lo = m + 1; else hi = m; } return lo; };
    const push = (map, id, j) => {
      let list = map.get(id);
      if (!list) map.set(id, (list = []));
      if (!list.some(q => q.seg === j.seg && Math.abs(q.x - j.x) < 1e-6 && Math.abs(q.y - j.y) < 1e-6)) list.push(j);
    };
    for (const h of H) {
      for (let k = firstAtLeast(h.x0 + JUMP_CLEAR + 1e-9); k < V.length && V[k].x < h.x1 - JUMP_CLEAR; k++) {
        const v = V[k];
        if (v.id === h.id) continue;
        if (h.y - v.y0 > JUMP_CLEAR && v.y1 - h.y > JUMP_CLEAR) {
          if (hops && !h.wave) push(out, h.id, { seg: h.seg, x: v.x, y: h.y });
          push(crossings, h.id, { seg: h.seg, x: v.x, y: h.y });
          push(crossings, v.id, { seg: v.seg, x: v.x, y: h.y });
        }
      }
    }
    for (const list of out.values()) list.sort((a, b) => a.seg - b.seg || a.x - b.x);
    for (const list of crossings.values()) list.sort((a, b) => a.seg - b.seg || a.x - b.x || a.y - b.y);
    return out;
  }

  /* ================================================================================================================
   * Text, shapes, blocks
   * ============================================================================================================== */

  /** Text item: (x, y) is the anchor at the TOP of the first line; anchor start|middle|end; rot about (x, y). */
  function buildText(item, opts = {}) {
    const g = itemGroup(item);
    const tb = PID.Model.textBox(item);
    const rot = +item.rot || 0;
    const inner = S('g', { class: 'text-body', transform: rot ? `rotate(${f(rot)} ${f(item.x)} ${f(item.y)})` : null });
    const pad = 4;
    if (opts.hit !== false) {
      inner.appendChild(S('rect', { class: 'hit', x: tb.x - 3, y: tb.y - 3, width: tb.width + 6, height: tb.height + 6, fill: 'transparent', stroke: 'none' }));
    }
    if (item.box) {
      inner.appendChild(S('rect', {
        class: 'box', x: tb.x - pad, y: tb.y - pad, width: tb.width + 2 * pad, height: tb.height + 2 * pad,
        fill: PAPER, stroke: 'currentColor', 'stroke-width': 1,
      }));
    }
    const t = S('text', {
      class: 'text', x: item.x, 'font-family': FONT, 'font-size': tb.size, 'text-anchor': item.anchor || 'start',
      'font-weight': item.bold ? 'bold' : null, 'font-style': item.italic ? 'italic' : null, fill: 'currentColor',
    });
    preserveSpace(t);
    tb.lines.forEach((ln, i) => t.appendChild(S('tspan', { x: item.x, y: baseline(item.y, i, tb.lineHeight, tb.size), text: ln })));
    inner.appendChild(t);
    g.appendChild(inner);
    return g;
  }

  function shapeDash(dash, sw) {
    const raw = PID.Symbols.dashArray(dash);
    if (!raw) return null;
    const k = Math.max(1, +sw || 1);
    if (k === 1) return raw;
    return raw.split(/[\s,]+/).filter(Boolean).map(v => f(parseFloat(v) * k)).join(' ');
  }

  /** Annotation shape. The interior never blocks clicks: only a wide transparent stroke is hit-testable. */
  function buildShape(item, opts = {}) {
    const g = itemGroup(item, `shape-${item.shape}`);
    const sw = +item.sw > 0 ? +item.sw : 1;
    const x = +item.x || 0, y = +item.y || 0, w = +item.w || 0, h = +item.h || 0;
    const geo = () => {
      if (item.shape === 'line') return ['line', { x1: x, y1: y, x2: x + w, y2: y + h }];
      const bx = Math.min(x, x + w), by = Math.min(y, y + h), bw = Math.abs(w), bh = Math.abs(h);
      if (item.shape === 'ellipse') return ['ellipse', { cx: bx + bw / 2, cy: by + bh / 2, rx: bw / 2, ry: bh / 2 }];
      return ['rect', { x: bx, y: by, width: bw, height: bh }];
    };
    const [tag, attrs] = geo();
    if (opts.hit !== false) {
      g.appendChild(S(tag, Object.assign({}, attrs, {
        class: 'hit', fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(10, sw + 8), 'pointer-events': 'stroke',
      })));
    }
    g.appendChild(S(tag, Object.assign({}, attrs, {
      class: 'shape', fill: item.shape === 'line' ? 'none' : (item.fill || 'none'), stroke: 'currentColor', 'stroke-width': sw,
      'stroke-dasharray': shapeDash(item.dash, sw), 'stroke-linecap': item.dash === 'dotted' ? 'round' : 'butt',
      'stroke-linejoin': 'miter', 'pointer-events': 'none',
    })));
    if (item.label) {
      const cx = x + w / 2, cy = y + h / 2;
      const lines = String(item.label).split('\n');
      const lh = 12;
      const isLine = item.shape === 'line' && (w || h);
      // lines: label sits above the line, along it (readable angle); rect/ellipse: centred
      const ang = isLine ? readableAngle(Math.atan2(h, w) * 180 / Math.PI) : 0;
      const top = isLine ? cy - sw / 2 - 4 - lines.length * lh + (lh - LABEL_SIZE) / 2 : cy - lines.length * lh / 2;
      const t = haloText({
        class: 'label', 'data-role': 'label', x: cx, 'font-size': LABEL_SIZE, 'text-anchor': 'middle',
        transform: Math.abs(ang) > 1e-6 ? `rotate(${f(ang)} ${f(cx)} ${f(cy)})` : null,
      }, 2.5);
      lines.forEach((ln, i) => t.appendChild(S('tspan', { x: cx, y: baseline(top, i, lh, LABEL_SIZE), text: ln })));
      g.appendChild(t);
    }
    return g;
  }

  /** Block item: delegated to PID.Sheet.renderBlock when available, else a bordered placeholder. */
  function buildBlock(item, doc, opts = {}) {
    const g = itemGroup(item, `block-${item.kind || 'note'}`);
    let inner = null;
    if (PID.Sheet && typeof PID.Sheet.renderBlock === 'function') {
      try { inner = PID.Sheet.renderBlock(item, doc || (PID.app && PID.app.doc)); } catch (e) { console.error('[PID.Render] Sheet.renderBlock failed:', e); inner = null; }
    }
    if (inner && inner.nodeType === 1) {
      inner.removeAttribute('data-id');
      inner.querySelectorAll('[data-id]').forEach(el => el.removeAttribute('data-id'));
      g.appendChild(inner);
      return g;
    }
    // placeholder
    const x = +item.x || 0, y = +item.y || 0, w = +item.w || 260;
    const lines = String(item.text || '').split('\n').filter((l, i, a) => l || i < a.length - 1);
    const h = Math.max(48, 30 + lines.length * 13 + 8);
    g.appendChild(S('rect', { class: 'block-frame', x, y, width: w, height: h, fill: PAPER, stroke: 'currentColor', 'stroke-width': 1 }));
    g.appendChild(S('line', { x1: x, y1: y + 22, x2: x + w, y2: y + 22, stroke: 'currentColor', 'stroke-width': 0.75 }));
    g.appendChild(S('text', {
      x: x + 8, y: y + 15, 'font-family': FONT, 'font-size': 10, 'font-weight': 'bold', fill: 'currentColor',
      text: item.title || (item.kind === 'equipmentTable' ? 'EQUIPMENT LIST' : 'NOTES'),
    }));
    if (lines.length) {
      const t = S('text', { x: x + 8, 'font-family': FONT, 'font-size': 9, fill: 'currentColor' });
      preserveSpace(t);
      lines.forEach((ln, i) => t.appendChild(S('tspan', { x: x + 8, y: y + 38 + i * 13, text: ln })));
      g.appendChild(t);
    }
    return g;
  }

  /** Dispatch by item type. opts: {jumps, jumpMode, hit}. */
  function buildItem(item, doc, opts = {}) {
    if (!item) return null;
    try {
      switch (item.type) {
        case 'component': return buildComponent(item, doc, opts);
        case 'pipe': return buildPipe(item, Object.assign({ jumpMode: doc && doc.settings ? doc.settings.lineJumps : 'arc' }, opts));
        case 'text': return buildText(item, opts);
        case 'shape': return buildShape(item, opts);
        case 'block': return buildBlock(item, doc, opts);
        default: return itemGroup(item, 'unknown');
      }
    } catch (e) {
      console.error(`[PID.Render] item ${item.id} (${item.type}) failed to render:`, e);
      return itemGroup(item, 'error');
    }
  }

  /* ================================================================================================================
   * Live renderer
   * ============================================================================================================== */

  const BLOCK_DATA_KEYS = ['tag', 'desc', 'props', 'symbol', 'showTag'];

  class Renderer {
    constructor(layer, doc, opts = {}) {
      this.layer = layer;
      this.doc = doc;
      this.opts = opts;
      this.els = new Map();     // id -> group element
      this.types = new Map();   // id -> type (kept for removed items)
      this.jumps = new Map();   // pipeId -> jumps
      this.jumpSig = new Map(); // pipeId -> signature of the jumps it was rendered with
      this._off = [
        doc.on('change', e => this.onChange(e)),
        PID.bus.on('library:change', e => this.onLibrary(e)),
      ];
      this.renderAll();
    }

    detach() {
      this._off.forEach(off => off());
      this._off = [];
      const i = live.indexOf(this);
      if (i >= 0) live.splice(i, 1);
      if (byLayer.get(this.layer) === this) byLayer.delete(this.layer);
    }

    renderAll() {
      const doc = this.doc;
      while (this.layer.firstChild) this.layer.removeChild(this.layer.firstChild);
      this.els.clear(); this.types.clear(); this.jumpSig.clear();
      this.states = layerStates(doc);
      this.jumps = this.findJumps();
      this.labels = autoLabels(doc, this.jumps, this.hidden());
      const frag = document.createDocumentFragment();
      for (const it of doc.items) {
        const el = this.build(it);
        if (!el) continue;
        frag.appendChild(el);
        this.els.set(it.id, el);
        this.types.set(it.id, it.type);
      }
      this.layer.appendChild(frag);
      PID.bus.emit('render:all', { layer: this.layer });
    }

    hidden() { return hiddenIn(this.states); }
    findJumps() { return computeJumps(this.doc, { skip: this.hidden() }); }

    /** Element of an item as its layer wants it (js/layers-lib.js): colour, or not displayed. */
    build(it) {
      const el = this.buildPlain(it);
      const s = el && this.states && this.states.get(it.id);
      if (s) {
        layerColor(el, it, s);
        if (!s.visible) el.classList.add('layer-hidden');
      }
      return el;
    }

    buildPlain(it) {
      if (it.type !== 'pipe') return buildItem(it, this.doc, { hit: this.opts.hit });
      const jumps = this.jumps.get(it.id) || [];
      const crossings = (this.jumps.crossings && this.jumps.crossings.get(it.id)) || [];
      const labelAt = this.labels ? this.labels.get(it.id) : undefined;
      this.jumpSig.set(it.id, pipeSig(it, jumps, crossings, labelAt));
      return buildItem(it, this.doc, { jumps, crossings, labelAt, hit: this.opts.hit });
    }

    /** Re-render one item in place (keeps z-position and extra classes such as 'selected'). */
    rerender(id) {
      const it = this.doc.get(id);
      const old = this.els.get(id);
      if (!it) { if (old) old.remove(); this.els.delete(id); return null; }
      const el = this.build(it);
      if (!el) return null;
      if (old) {
        old.classList.forEach(c => { if (!/^(item|item-|lt-|shape-|block-|locked$|layer-hidden$|missing$|error$)/.test(c)) el.classList.add(c); });
      }
      if (old && old.parentNode === this.layer) this.layer.replaceChild(el, old);
      else this.insert(it, el);
      this.els.set(id, el);
      this.types.set(id, it.type);
      return el;
    }

    insert(it, el) {
      const items = this.doc.items;
      const idx = items.indexOf(it);
      for (let j = idx + 1; j > 0 && j < items.length; j++) {
        const next = this.els.get(items[j].id);
        if (next && next.parentNode === this.layer) { this.layer.insertBefore(el, next); return; }
      }
      this.layer.appendChild(el);
    }

    reorderDom() {
      for (const it of this.doc.items) {
        const el = this.els.get(it.id);
        if (el) this.layer.appendChild(el);
      }
    }

    onChange(e) {
      if (!e) return;
      const doc = this.doc;
      if (e.kind === 'reset') { this.renderAll(); return; }
      const ids = e.ids || [];
      const typeOf = id => (doc.get(id) ? doc.get(id).type : this.types.get(id));
      const pipeTouched = ids.some(id => typeOf(id) === 'pipe') ||
        (e.kind === 'settings' && (!e.keys || e.keys.indexOf('lineJumps') >= 0 || e.keys.indexOf('layers') >= 0));
      const before = this.states;
      this.states = layerStates(doc);
      const compTouched = (e.kind === 'add' || e.kind === 'remove' ||
        (e.kind === 'update' && (!e.keys || e.keys.some(k => BLOCK_DATA_KEYS.indexOf(k) >= 0)))) &&
        ids.some(id => typeOf(id) === 'component');
      if (pipeTouched) this.jumps = this.findJumps();
      // automatic line labels avoid symbols, tags and each other: any geometry change may move some of them
      const labelsLive = !!(PID.LabelLayout && e.kind !== 'reorder');
      if (labelsLive) this.labels = autoLabels(doc, this.jumps, this.hidden());
      const done = new Set();

      switch (e.kind) {
        case 'add':
          for (const id of ids) {
            const it = doc.get(id);
            if (!it) continue;
            const old = this.els.get(id);
            if (old) old.remove();
            const el = this.build(it);
            if (!el) continue;
            this.insert(it, el);
            this.els.set(id, el);
            this.types.set(id, it.type);
            done.add(id);
          }
          break;
        case 'update':
          ids.forEach(id => { this.rerender(id); done.add(id); });
          break;
        case 'remove':
          for (const id of ids) {
            const el = this.els.get(id);
            if (el) el.remove();
            this.els.delete(id);
            this.jumpSig.delete(id);
            this.types.delete(id);
          }
          break;
        case 'reorder':
          this.reorderDom();
          break;
        default:
          break;
      }

      if (pipeTouched || labelsLive) {
        const modeChanged = e.kind === 'settings'; // jump style changed: every pipe with jumps must be redrawn
        const cr = this.jumps.crossings;
        for (const it of doc.items) {
          if (it.type !== 'pipe' || done.has(it.id)) continue;
          const jumps = this.jumps.get(it.id) || [];
          const s = pipeSig(it, jumps, (cr && cr.get(it.id)) || [], this.labels ? this.labels.get(it.id) : undefined);
          if (s !== this.jumpSig.get(it.id) || (modeChanged && jumps.length)) { this.rerender(it.id); done.add(it.id); }
        }
      }
      if (before || this.states) { // layer changed, or another line type moved a valve to another discipline
        for (const it of doc.items) {
          if (!done.has(it.id) && stateKey(before, it.id) !== stateKey(this.states, it.id)) { this.rerender(it.id); done.add(it.id); }
        }
      }
      if (compTouched) this.rerenderBlocks(done);
    }

    rerenderBlocks(done = new Set()) {
      for (const it of this.doc.items) if (it.type === 'block' && !done.has(it.id)) this.rerender(it.id);
    }

    onLibrary(e) {
      const id = e && e.id, before = this.states;
      this.states = layerStates(this.doc); // the changed symbol may belong to another discipline layer now
      for (const it of this.doc.items) {
        if ((it.type === 'component' && (!id || it.symbol === id)) || stateKey(before, it.id) !== stateKey(this.states, it.id)) this.rerender(it.id);
      }
      this.rerenderBlocks();
    }
  }

  const layerStates = doc => (PID.LayerLib ? PID.LayerLib.states(doc) : null);
  /** Test 'is this item on a hidden layer?', or null when no layer rules apply. */
  const hiddenIn = states => (states ? id => !states.get(id).visible : null);
  const stateKey = (states, id) => { const s = states && states.get(id); return s ? `${s.visible ? 1 : 0}${s.color || ''}` : '1'; };
  /** The layer colour applies to items without a colour of their own. */
  function layerColor(el, it, s) { if (s.color && !it.color) el.setAttribute('color', s.color); }

  const sig = jumps => (jumps && jumps.length ? jumps.map(j => `${j.seg}:${f(j.x)}:${f(j.y)}`).join('|') : '');
  /** What a pipe's rendering depends on besides its own data: its hops, and its crossings when it shows a label. */
  const pipeSig = (pipe, jumps, crossings, labelAt) =>
    sig(jumps) + (pipe.showLabel !== false && pipe.lineNo && (pipe.labelPos === null || pipe.labelPos === undefined || pipe.labelPos === '')
      ? '#' + sig(crossings) + (labelAt ? `@${f(labelAt.x)}:${f(labelAt.y)}:${labelAt.below ? 1 : 0}` : '') : '');
  /** Positions of the automatic line labels (PID.LabelLayout, js/quality.js) or null when that module is absent.
   *  skip(id): items that are not drawn. */
  function autoLabels(doc, jumps, skip) {
    if (!PID.LabelLayout || !PID.LabelLayout.compute || !doc || (doc.settings && doc.settings.autoLabels === false)) return null;
    try { return PID.LabelLayout.compute(doc, jumps, { skip }); } catch (err) { console.error('[PID.Render] label layout', err); return null; }
  }

  /* ================================================================================================================
   * Public API
   * ============================================================================================================== */

  const Render = {
    JUMP_R, JUMP_GAP, HIT_W,
    buildItem,
    buildComponent,
    buildPipe,
    buildText,
    buildShape,
    buildBlock,
    computeJumps,
    pathWithJumps,
    pipeLabelAnchor,

    /** Render `doc` into `layerG` and keep it in sync (incremental by id). Returns a controller {layer, doc, detach(),
     *  renderAll(), rerender(id), elementFor(id), jumps()}. Attaching again to the same layer detaches the previous
     *  renderer of that layer. opts: {hit=true} (false = no hit helpers). Render.elementFor / Render.bbox search all
     *  live renderers, most recent first. */
    attach(layerG, doc, opts = {}) {
      if (!layerG || !doc) throw new Error('PID.Render.attach(layerG, doc): both arguments are required');
      const prev = byLayer.get(layerG);
      if (prev) prev.detach(); // one live renderer per layer
      const r = new Renderer(layerG, doc, opts);
      byLayer.set(layerG, r);
      live.push(r);
      return {
        layer: layerG, doc,
        detach: () => r.detach(),
        renderAll: () => r.renderAll(),
        rerender: id => r.rerender(id),
        elementFor: id => r.els.get(id) || null,
        jumps: () => r.jumps,
      };
    },

    /** The rendered group of an item (from the live attach() renderers, most recent first), or null. */
    elementFor(id) {
      if (!id) return null;
      for (let i = live.length - 1; i >= 0; i--) {
        const el = live[i].els.get(id);
        if (el) return el;
      }
      try { return document.querySelector(`.item[data-id="${CSS.escape(id)}"]`); } catch (e) { return null; }
    },

    /** World bbox of a rendered item via getBBox(): {x,y,w,h} or null. */
    bbox(id) {
      const el = Render.elementFor(id);
      if (!el || !el.isConnected) return null;
      try {
        const b = el.getBBox();
        return { x: b.x, y: b.y, w: b.width, h: b.height };
      } catch (e) { return null; }
    },

    /** Render every item of `doc` into `targetG` once (no listeners). opts: {jumps=true, hit=false, output, screen}.
     *  output: as printed — without the items of layers that are hidden or do not print; screen: without hidden layers. */
    renderStatic(doc, targetG, opts = {}) {
      const states = layerStates(doc);
      const hidden = hiddenIn(states);
      const left = !states ? null : opts.output ? id => !PID.LayerLib.isPrinted(states.get(id)) : opts.screen ? hidden : null;
      const all = computeJumps(doc, { skip: left });
      const jumps = opts.jumps === false ? new Map() : all;
      // a line number is printed where the screen shows it: it makes room for everything visible there, printed or not
      const labels = opts.output && states ? autoLabels(doc, computeJumps(doc, { skip: hidden }), hidden) : autoLabels(doc, all, left);
      const frag = document.createDocumentFragment();
      for (const it of doc.items) {
        if (left && left(it.id)) continue;
        const pipe = it.type === 'pipe';
        const el = buildItem(it, doc, {
          jumps: pipe ? (jumps.get(it.id) || []) : undefined, crossings: pipe ? (all.crossings.get(it.id) || []) : undefined, hit: !!opts.hit,
          labelAt: pipe && labels ? labels.get(it.id) : undefined,
        });
        if (el && states) layerColor(el, it, states.get(it.id));
        if (el) frag.appendChild(el);
      }
      targetG.appendChild(frag);
      return targetG;
    },
  };

  PID.Render = Render;
})(window.PID);
