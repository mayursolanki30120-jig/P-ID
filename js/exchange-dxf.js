/* P&ID Designer — exchange-dxf.js
 * PID.Exchange.DXF: AutoCAD R12 (AC1009) ASCII DXF export of the active sheet + a structure validator and reader.
 *
 * The sheet is rendered off screen exactly like the SVG export (PID.Sheet.render + PID.Render.renderStatic) and the
 * resulting SVG tree is walked with the browser's own transforms (getScreenCTM) and computed styles, so the DXF matches
 * what is on screen: frame, title block, legend, symbols, lines, arrows, jumps, decorations and text.
 *
 *   units      millimetres, 1:1 on paper; the sheet's lower-left corner is (0,0), y up
 *   layers     one per item type (PID-EQUIPMENT, PID-VALVES, PID-INSTRUMENTS, PID-LINES-PROCESS, PID-TAGS, PID-SHEET …)
 *   symbols    'blocks'   = one BLOCK per symbol variant (geometry on layer 0, inherits the INSERT's layer) + INSERT with
 *                           rotation / mirroring; optional invisible TAG / SYMBOL / DESCRIPTION attributes
 *              'exploded' = plain LINE / POLYLINE (with bulges) / CIRCLE / SOLID entities
 *   text       TEXT entities (Arial TrueType styles), upright, justified like the drawing
 *   fills      SOLID entities (ear-clipped polygons) and filled discs (width polylines); white "paper" masks are left out
 *   line types one LTYPE per dash pattern in use (pattern in mm), widths as constant polyline widths (optional)
 *
 * API: build(docJSON, opts) -> {text, stats, layers, warnings}; validate(text) -> {ok, errors, warnings, counts};
 *      parse(text) -> {header, tables, blocks, entities}; LAYERS.
 */
(function (PID) {
  'use strict';

  const MM = PID.MM || 3.7795275591;
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  /* ================================================================================================================
   * Layers
   * ============================================================================================================== */

  const LAYERS = [
    { key: 'equipment', name: 'PID-EQUIPMENT', color: 4, desc: 'Equipment symbols' },
    { key: 'valves', name: 'PID-VALVES', color: 3, desc: 'Valves, actuated valves, relief devices' },
    { key: 'instruments', name: 'PID-INSTRUMENTS', color: 6, desc: 'Instrument bubbles and primary elements' },
    { key: 'fittings', name: 'PID-FITTINGS', color: 30, desc: 'Piping fittings' },
    { key: 'connectors', name: 'PID-CONNECTORS', color: 140, desc: 'Off-page connectors, flags, labels' },
    { key: 'symbols', name: 'PID-SYMBOLS', color: 8, desc: 'Other and custom symbols' },
    { key: 'process', name: 'PID-LINES-PROCESS', color: 7, desc: 'Process lines' },
    { key: 'utility', name: 'PID-LINES-UTILITY', color: 5, desc: 'Utility and future lines' },
    { key: 'signal', name: 'PID-LINES-SIGNAL', color: 200, desc: 'Instrument signal lines' },
    { key: 'tags', name: 'PID-TAGS', color: 2, desc: 'Item tags and descriptions' },
    { key: 'lineno', name: 'PID-LINE-NUMBERS', color: 2, desc: 'Line number labels' },
    { key: 'symtext', name: 'PID-SYMBOL-TEXT', color: 7, desc: 'Text inside symbols' },
    { key: 'text', name: 'PID-TEXT', color: 7, desc: 'Free text' },
    { key: 'annotation', name: 'PID-ANNOTATION', color: 8, desc: 'Annotation shapes' },
    { key: 'tables', name: 'PID-TABLES', color: 8, desc: 'Notes and equipment tables' },
    { key: 'revision', name: 'PID-REVISION', color: 1, desc: 'Revision clouds and triangles' },
    { key: 'sheet', name: 'PID-SHEET', color: 8, desc: 'Frame, zones, title block, legend' },
    { key: 'sheettext', name: 'PID-SHEET-TEXT', color: 7, desc: 'Sheet text' },
  ];
  /** Approximate RGB of the AutoCAD colour indices used (for the dialog's layer chips). */
  const ACI_RGB = { 1: '#ff0000', 2: '#e6c700', 3: '#00b000', 4: '#00b8c8', 5: '#2050ff', 6: '#d000d0', 7: 'currentColor', 8: '#808080', 9: '#c0c0c0', 30: '#ff7f00', 140: '#0095e0', 200: '#8a2be2' };
  /** AutoCAD colour number closest to a #rrggbb colour (7 = black / white for none). */
  function nearestAci(color) {
    if (!color) return 7;
    const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
    const a = rgb(color);
    let best = 7, bd = Math.hypot(...a);
    for (const k in ACI_RGB) {
      if (ACI_RGB[k][0] !== '#') continue;
      const b = rgb(ACI_RGB[k]), d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (d < bd) { bd = d; best = +k; }
    }
    return best;
  }

  const CATEGORY_LAYER = {
    'Valves': 'valves', 'Actuated Valves': 'valves', 'Relief & Regulators': 'valves',
    'Instruments': 'instruments', 'Primary Elements': 'instruments',
    'Piping & Fittings': 'fittings', 'Connectors & Labels': 'connectors',
  };
  function componentLayer(def) {
    if (!def) return 'symbols';
    if (def.instrument) return 'instruments';
    if (CATEGORY_LAYER[def.category]) return CATEGORY_LAYER[def.category];
    if (def.equipment) return 'equipment';
    return 'symbols';
  }
  function pipeLayer(pipe) {
    const lt = PID.LineTypes && PID.LineTypes[pipe.lineType];
    if (lt && lt.group === 'signal') return 'signal';
    if (pipe.lineType === 'utility' || pipe.lineType === 'future') return 'utility';
    return 'process';
  }

  /* ================================================================================================================
   * Small math
   * ============================================================================================================== */

  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  function fmt(n) {
    if (!isFinite(n)) n = 0;
    let s = (Math.round(n * 10000) / 10000).toString();
    if (s.indexOf('e') >= 0) s = n.toFixed(6);
    return s === '-0' ? '0' : s;
  }
  /** SVGMatrix / DOMMatrix -> [a,b,c,d,e,f] */
  const mat = m => [m.a, m.b, m.c, m.d, m.e, m.f];
  const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const det = m => m[0] * m[3] - m[1] * m[2];
  function invert(m) {
    const d = det(m);
    if (Math.abs(d) < 1e-12) return [1, 0, 0, 1, 0, 0];
    return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
  }
  const mul = (p, q) => [ // p · q (apply q first)
    p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5],
  ];
  const scaleOf = m => Math.sqrt(Math.abs(det(m)));
  const uniform = m => {
    const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
    const dot = m[0] * m[2] + m[1] * m[3];
    return Math.abs(sx - sy) <= 1e-6 * Math.max(sx, sy, 1) && Math.abs(dot) <= 1e-6 * Math.max(sx * sy, 1);
  };

  function parseColor(v) {
    if (!v || v === 'none' || v === 'transparent') return null;
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/.exec(v);
    if (m) {
      let a = m[4] === undefined ? 1 : (/%$/.test(m[4]) ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
      if (a <= 0.02) return null;
      return { r: +m[1], g: +m[2], b: +m[3], a };
    }
    const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
    if (h) {
      const s = h[1].length === 3 ? h[1].split('').map(c => c + c).join('') : h[1];
      return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16), a: 1 };
    }
    return v === 'white' ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 };
  }
  const isLight = c => c && c.r > 222 && c.g > 222 && c.b > 222;

  /* ================================================================================================================
   * Polygon helpers
   * ============================================================================================================== */

  function area2(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
    return a;
  }
  /** Ear clipping of a simple polygon -> triangles [[p,q,r], ...]. Falls back to a fan. */
  function triangulate(input) {
    let pts = input.filter((p, i) => i === 0 || Math.hypot(p[0] - input[i - 1][0], p[1] - input[i - 1][1]) > 1e-6);
    if (pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6) pts.pop();
    if (pts.length < 3) return [];
    if (area2(pts) < 0) pts = pts.slice().reverse();
    const out = [];
    const idx = pts.map((_, i) => i);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const inside = (p, a, b, c) => cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;
    let guard = 0;
    while (idx.length > 3 && guard++ < 10000) {
      let cut = false;
      for (let i = 0; i < idx.length; i++) {
        const a = pts[idx[(i + idx.length - 1) % idx.length]], b = pts[idx[i]], c = pts[idx[(i + 1) % idx.length]];
        if (cross(a, b, c) <= 1e-9) continue;
        let ok = true;
        for (let k = 0; k < idx.length && ok; k++) {
          const p = pts[idx[k]];
          if (p === a || p === b || p === c) continue;
          if (inside(p, a, b, c)) ok = false;
        }
        if (!ok) continue;
        out.push([a, b, c]);
        idx.splice(i, 1);
        cut = true;
        break;
      }
      if (!cut) { // not simple: fan of what is left
        for (let i = 1; i < idx.length - 1; i++) out.push([pts[idx[0]], pts[idx[i]], pts[idx[i + 1]]]);
        return out;
      }
    }
    if (idx.length === 3) out.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
    return out;
  }

  /* ================================================================================================================
   * SVG path flattening (local coordinates). Arcs keep a bulge when they are circular.
   * subpath = {pts: [[x, y, bulge?]], closed}; bulge > 0 = clockwise on screen (y down)
   * ============================================================================================================== */

  function arcCenter(x1, y1, rx, ry, phi, fa, fs, x2, y2) {
    const cos = Math.cos(phi), sin = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
    rx = Math.abs(rx); ry = Math.abs(ry);
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
    const num0 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let co = den ? Math.sqrt(Math.max(0, num0 / den)) : 0;
    if (fa === fs) co = -co;
    const cxp = co * (rx * y1p / ry), cyp = co * (-ry * x1p / rx);
    const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => {
      const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      return a;
    };
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!fs && dt > 0) dt -= 2 * Math.PI;
    else if (fs && dt < 0) dt += 2 * Math.PI;
    return { cx, cy, rx, ry, phi, t1, dt };
  }

  function flattenPath(d, circleOK) {
    const G = PID.Geom;
    const cmds = G && G.parsePath ? G.parsePath(d) : [];
    const subs = [];
    let cur = null, x = 0, y = 0, sx = 0, sy = 0, lastC = null, lastQ = null;
    const start = (px, py) => { cur = { pts: [[px, py]], closed: false }; subs.push(cur); };
    const lineTo = (px, py) => { if (!cur) start(x, y); cur.pts.push([px, py]); };
    const bez = (pts, n) => {
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        let px, py;
        if (pts.length === 4) {
          px = u * u * u * pts[0][0] + 3 * u * u * t * pts[1][0] + 3 * u * t * t * pts[2][0] + t * t * t * pts[3][0];
          py = u * u * u * pts[0][1] + 3 * u * u * t * pts[1][1] + 3 * u * t * t * pts[2][1] + t * t * t * pts[3][1];
        } else {
          px = u * u * pts[0][0] + 2 * u * t * pts[1][0] + t * t * pts[2][0];
          py = u * u * pts[0][1] + 2 * u * t * pts[1][1] + t * t * pts[2][1];
        }
        lineTo(px, py);
      }
    };
    const segN = pts => {
      let L = 0;
      for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      return Math.max(4, Math.min(32, Math.ceil(L / 3)));
    };
    for (const { cmd, args: a } of cmds) {
      const U = cmd.toUpperCase();
      if (U !== 'C' && U !== 'S') lastC = null;
      if (U !== 'Q' && U !== 'T') lastQ = null;
      switch (U) {
        case 'M': x = sx = a[0]; y = sy = a[1]; start(x, y); break;
        case 'L': lineTo(a[0], a[1]); x = a[0]; y = a[1]; break;
        case 'H': lineTo(a[0], y); x = a[0]; break;
        case 'V': lineTo(x, a[0]); y = a[0]; break;
        case 'C': {
          const P = [[x, y], [a[0], a[1]], [a[2], a[3]], [a[4], a[5]]];
          bez(P, segN(P)); lastC = [a[2], a[3]]; x = a[4]; y = a[5]; break;
        }
        case 'S': {
          const c1 = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
          const P = [[x, y], c1, [a[0], a[1]], [a[2], a[3]]];
          bez(P, segN(P)); lastC = [a[0], a[1]]; x = a[2]; y = a[3]; break;
        }
        case 'Q': {
          const P = [[x, y], [a[0], a[1]], [a[2], a[3]]];
          bez(P, segN(P)); lastQ = [a[0], a[1]]; x = a[2]; y = a[3]; break;
        }
        case 'T': {
          const c1 = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y];
          const P = [[x, y], c1, [a[0], a[1]]];
          bez(P, segN(P)); lastQ = c1; x = a[0]; y = a[1]; break;
        }
        case 'A': {
          const [rx, ry, rot, fa, fs, x2, y2] = a;
          if (!cur) start(x, y);
          if ((x === x2 && y === y2)) break;
          if (!rx || !ry) { lineTo(x2, y2); x = x2; y = y2; break; }
          const c = arcCenter(x, y, rx, ry, rot * Math.PI / 180, fa, fs, x2, y2);
          if (circleOK && Math.abs(c.rx - c.ry) <= 1e-6 * Math.max(c.rx, 1)) {
            // split sweeps over 180° so bulges stay small (and full circles work)
            const parts = Math.abs(c.dt) > Math.PI * 0.999 ? 2 : 1;
            for (let k = 1; k <= parts; k++) {
              const t = c.t1 + c.dt * k / parts;
              const px = k === parts ? x2 : c.cx + c.rx * Math.cos(t), py = k === parts ? y2 : c.cy + c.rx * Math.sin(t);
              const last = cur.pts[cur.pts.length - 1];
              last[2] = Math.tan(c.dt / parts / 4); // dt > 0 = clockwise on screen
              cur.pts.push([px, py]);
            }
          } else {
            const n = Math.max(6, Math.min(64, Math.ceil(Math.abs(c.dt) / (Math.PI / 24))));
            const cos = Math.cos(c.phi), sin = Math.sin(c.phi);
            for (let i = 1; i <= n; i++) {
              const t = c.t1 + c.dt * i / n;
              const ex = c.rx * Math.cos(t), ey = c.ry * Math.sin(t);
              lineTo(i === n ? x2 : c.cx + cos * ex - sin * ey, i === n ? y2 : c.cy + sin * ex + cos * ey);
            }
          }
          x = x2; y = y2;
          break;
        }
        case 'Z':
          if (cur) {
            const f = cur.pts[0], l = cur.pts[cur.pts.length - 1];
            if (cur.pts.length > 1 && Math.hypot(f[0] - l[0], f[1] - l[1]) < 1e-9 && !l[2]) cur.pts.pop();
            cur.closed = true;
          }
          x = sx; y = sy; cur = null;
          break;
        default: break;
      }
    }
    return subs.filter(s => s.pts.length > 1 || (s.closed && s.pts.length > 2));
  }

  /* ================================================================================================================
   * DXF writer
   * ============================================================================================================== */

  function encodeText(s) {
    let out = '';
    for (const ch of String(s)) {
      const c = ch.codePointAt(0);
      if (c < 32) continue;
      if (c < 127) out += ch;
      else if (c <= 0xFFFF) out += '\\U+' + c.toString(16).toUpperCase().padStart(4, '0');
      else out += '?';
    }
    return out.replace(/%%/g, '%%%%%%');
  }
  const blockName = s => String(s).toUpperCase().replace(/[^A-Z0-9_$-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28) || 'SYMBOL';

  class Out {
    constructor() { this.lines = []; }
    g(code, value) { this.lines.push(String(code).padStart(3, ' '), typeof value === 'number' ? fmt(value) : String(value)); return this; }
    pt(base, x, y, z) { this.g(base, x).g(base + 10, y); if (z !== undefined) this.g(base + 20, z); return this; }
    toString() { return this.lines.join('\n') + '\n'; }
  }

  /** Write one collected entity (already in output coordinates). Returns the number of top-level records. */
  function writeEntity(o, e, layer) {
    const L = layer || e.layer;
    const lt = e.ltype && e.ltype !== 'CONTINUOUS' ? e.ltype : null;
    const head = type => { o.g(0, type).g(8, L); if (lt) o.g(6, lt); };
    switch (e.t) {
      case 'line':
        head('LINE'); o.pt(10, e.a[0], e.a[1], 0).pt(11, e.b[0], e.b[1], 0);
        return 1;
      case 'circle':
        head('CIRCLE'); o.pt(10, e.c[0], e.c[1], 0).g(40, e.r);
        return 1;
      case 'poly': {
        head('POLYLINE');
        o.g(66, 1).pt(10, 0, 0, 0).g(70, (e.closed ? 1 : 0) | (lt ? 128 : 0));
        if (e.width) o.g(40, e.width).g(41, e.width);
        for (const p of e.pts) {
          o.g(0, 'VERTEX').g(8, L);
          o.pt(10, p[0], p[1], 0);
          if (p[2]) o.g(42, p[2]);
        }
        o.g(0, 'SEQEND').g(8, L);
        return 1;
      }
      case 'solid': {
        const p = e.pts;
        head('SOLID');
        // SOLID vertex order: 1, 2, 4, 3 (a triangle repeats its last point)
        o.pt(10, p[0][0], p[0][1], 0).pt(11, p[1][0], p[1][1], 0);
        const p3 = p.length > 3 ? p[3] : p[2];
        o.pt(12, p3[0], p3[1], 0).pt(13, p[2][0], p[2][1], 0);
        return 1;
      }
      case 'text': {
        o.g(0, 'TEXT').g(8, L);
        o.pt(10, e.p[0], e.p[1], 0).g(40, e.h).g(1, encodeText(e.value));
        if (e.rot) o.g(50, e.rot);
        o.g(7, e.style || 'PID_ARIAL');
        if (e.just) { o.g(72, e.just).pt(11, e.p[0], e.p[1], 0); }
        return 1;
      }
      default: return 0;
    }
  }

  /* ================================================================================================================
   * SVG walker
   * ============================================================================================================== */

  const SKIP_TAGS = new Set(['title', 'desc', 'style', 'defs', 'clipPath', 'mask', 'marker', 'symbol', 'pattern', 'linearGradient', 'radialGradient', 'filter', 'metadata', 'script', 'foreignObject']);

  /**
   * Walk an attached SVG subtree. ctx: {rootInv, toOut(x,y)->[X,Y], sink(entity), layerFor(el, info), widths, warn}.
   * `base` is the inverse matrix that maps screen coordinates into the coordinate system being written.
   */
  function collect(node, env, base, info) {
    if (!node || node.nodeType !== 1) return;
    const tag = node.localName;
    if (SKIP_TAGS.has(tag)) return;
    if (node.classList && (node.classList.contains('hit') || node.classList.contains('handle'))) return;
    const cs = getComputedStyle(node);
    if (cs.display === 'none') return;
    if (env.skip && env.skip(node, info)) return;
    const inf = env.enter ? env.enter(node, info) : info;
    if (tag === 'g' || tag === 'svg' || tag === 'a') {
      for (let c = node.firstElementChild; c; c = c.nextElementSibling) collect(c, env, base, inf);
      return;
    }
    if (cs.visibility === 'hidden' || +cs.opacity === 0) return;
    if (tag === 'image') { env.left.images++; return; }
    let sm;
    try { sm = node.getScreenCTM(); } catch (e) { sm = null; }
    if (!sm) return;
    const m = mul(base, mat(sm));
    if (tag === 'text') { textEntities(node, cs, m, env, inf); return; }
    if (tag === 'use') return;
    shapeEntities(node, tag, cs, m, env, inf);
  }

  function strokeInfo(cs, m, env, inf) {
    const stroke = parseColor(cs.stroke);
    const sw = num(cs.strokeWidth);
    const k = scaleOf(m);
    let ltype = null;
    const da = cs.strokeDasharray;
    if (stroke && da && da !== 'none') {
      let arr = da.split(/[\s,]+/).map(num).filter(v => v >= 0);
      if (arr.length % 2) arr = arr.concat(arr);
      if (arr.some(v => v > 0)) ltype = env.ltype(arr.map(v => v * k / env.unit));
    }
    const wWorld = sw * k;
    let width = 0;
    if (env.widths && stroke && (wWorld >= 1.9 || (inf.role === 'pipeline' && wWorld >= 1.4))) width = wWorld / env.unit;
    return { stroke: !!stroke && sw > 0, ltype, width };
  }

  function shapeEntities(el, tag, cs, m, env, inf) {
    const layer = inf.layer;
    const st = strokeInfo(cs, m, env, inf);
    const fillC = parseColor(cs.fill);
    const fill = fillC && !isLight(fillC) && cs.fillOpacity !== '0';
    if (!st.stroke && !fill) return;
    const P = (x, y) => env.toOut(...apply(m, x, y));
    const flip = det(m) > 0 ? 1 : -1; // clockwise-on-screen bulges stay positive unless mirrored
    const circ = uniform(m);
    const a = n => num(el.getAttribute(n));
    let subs = [];
    const emitPolys = (list) => {
      for (const s of list) {
        const pts = s.pts.map(p => { const q = P(p[0], p[1]); return [q[0], q[1], p[2] ? p[2] * flip : 0]; });
        if (fill && (s.closed || pts.length > 2)) solids(pts, env, layer);
        if (!st.stroke) continue;
        if (pts.length === 2 && !s.closed && !pts[0][2] && !st.width) env.sink({ t: 'line', a: pts[0], b: pts[1], layer, ltype: st.ltype });
        else env.sink({ t: 'poly', pts, closed: s.closed, layer, ltype: st.ltype, width: st.width });
      }
    };
    switch (tag) {
      case 'line':
        subs = [{ pts: [[a('x1'), a('y1')], [a('x2'), a('y2')]], closed: false }];
        break;
      case 'rect': {
        const x = a('x'), y = a('y'), w = a('width'), h = a('height');
        if (w <= 0 || h <= 0) return;
        let rx = Math.min(num(el.getAttribute('rx') || el.getAttribute('ry')), w / 2, h / 2);
        if (rx > 0.01 && circ) {
          const B = Math.tan(Math.PI / 8); // 90° corner, clockwise on screen
          subs = [{ closed: true, pts: [[x + rx, y], [x + w - rx, y, B], [x + w, y + rx], [x + w, y + h - rx, B], [x + w - rx, y + h], [x + rx, y + h, B], [x, y + h - rx], [x, y + rx, B]] }];
          subs[0].pts[0][2] = 0;
        } else subs = [{ closed: true, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] }];
        break;
      }
      case 'circle': case 'ellipse': {
        const cx = a('cx'), cy = a('cy');
        const rx = tag === 'circle' ? a('r') : a('rx'), ry = tag === 'circle' ? a('r') : a('ry');
        if (rx <= 0 || ry <= 0) return;
        if (circ && Math.abs(rx - ry) < 1e-9) {
          const c = P(cx, cy), r = rx * scaleOf(m) / env.unit;
          if (fill && !st.stroke) { env.sink({ t: 'poly', closed: true, layer, width: r, pts: [[c[0] - r / 2, c[1], 1], [c[0] + r / 2, c[1], 1]] }); return; }
          if (fill) env.sink({ t: 'poly', closed: true, layer, width: r, pts: [[c[0] - r / 2, c[1], 1], [c[0] + r / 2, c[1], 1]] });
          if (st.width) env.sink({ t: 'poly', closed: true, layer, ltype: st.ltype, width: st.width, pts: [[c[0] - r, c[1], 1], [c[0] + r, c[1], 1]] });
          else env.sink({ t: 'circle', c, r, layer, ltype: st.ltype });
          return;
        }
        const n = 48, pts = [];
        for (let i = 0; i < n; i++) { const t = i / n * Math.PI * 2; pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); }
        subs = [{ pts, closed: true }];
        break;
      }
      case 'polyline': case 'polygon': {
        const nums = String(el.getAttribute('points') || '').trim().split(/[\s,]+/).map(parseFloat).filter(isFinite);
        const pts = [];
        for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
        if (pts.length < 2) return;
        subs = [{ pts, closed: tag === 'polygon' }];
        break;
      }
      case 'path':
        subs = flattenPath(el.getAttribute('d') || '', circ);
        break;
      default: return;
    }
    emitPolys(subs);
  }

  function solids(pts, env, layer) {
    // bulges are ignored for fills (fill arcs are rare: arrow heads and dots are polygons / circles)
    const tris = triangulate(pts.map(p => [p[0], p[1]]));
    // merge triangle pairs that form a convex quad sharing an edge is not needed: SOLID triangles are fine
    for (const t of tris) env.sink({ t: 'solid', pts: t, layer });
  }

  const BASELINE = { central: 0.35, middle: 0.3, hanging: 0.78, 'text-before-edge': 0.88, 'before-edge': 0.88, mathematical: 0.26, 'text-after-edge': -0.22, ideographic: -0.2 };

  function textEntities(el, cs, m, env, inf) {
    const fillC = parseColor(cs.fill);
    if (!fillC) return;
    const spans = Array.from(el.children).filter(c => c.localName === 'tspan');
    const parts = spans.length ? spans : [el];
    const bold = /bold|[6-9]00/.test(cs.fontWeight);
    for (const p of parts) {
      const value = (p.textContent || '').replace(/\s+$/, '');
      if (!value.trim()) continue;
      const pcs = p === el ? cs : getComputedStyle(p);
      const size = num(pcs.fontSize) || 10;
      const x = p.hasAttribute('x') ? num(String(p.getAttribute('x')).split(/[\s,]+/)[0]) : num(String(el.getAttribute('x') || 0).split(/[\s,]+/)[0]);
      const y = p.hasAttribute('y') ? num(String(p.getAttribute('y')).split(/[\s,]+/)[0]) : num(String(el.getAttribute('y') || 0).split(/[\s,]+/)[0]);
      const dyAttr = p.getAttribute('dy');
      const db = pcs.dominantBaseline && pcs.dominantBaseline !== 'auto' ? pcs.dominantBaseline : (cs.dominantBaseline || 'auto');
      const shift = (BASELINE[db] || 0) * size + (dyAttr && !/em$/.test(dyAttr) ? num(dyAttr) : dyAttr ? num(dyAttr) * size : 0);
      const at = env.toOut(...apply(m, x, y + shift));
      const ex = env.toVec(m[0], m[1]); // local x axis in output
      const hk = Math.hypot(m[2], m[3]);
      const rot = Math.atan2(ex[1], ex[0]) * 180 / Math.PI;
      const anchor = pcs.textAnchor || cs.textAnchor || 'start';
      env.sink({
        t: 'text', p: at, h: Math.max(0.1, size * 0.72 * hk / env.unit), value, layer: inf.textLayer || inf.layer,
        rot: Math.abs(rot) < 0.01 ? 0 : (rot + 360) % 360, just: anchor === 'middle' ? 1 : anchor === 'end' ? 2 : 0,
        style: bold ? 'PID_ARIAL_BOLD' : 'PID_ARIAL',
      });
    }
  }

  /* ================================================================================================================
   * Build
   * ============================================================================================================== */

  let host = null;
  function offscreen() {
    if (host && host.isConnected) return host;
    host = document.createElement('div');
    host.className = 'pid-dxf-host';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:-200000px;top:0;width:10px;height:10px;overflow:hidden;pointer-events:none;contain:strict;';
    (document.body || document.documentElement).appendChild(host);
    return host;
  }

  /**
   * build(docJSON | PID.Doc, opts)
   *   opts.symbols    'blocks' (default) | 'exploded'
   *   opts.sheet      include frame / title block / legend (default true)
   *   opts.colors     colour-coded layers (default false: every layer colour 7)
   *   opts.widths     polyline widths for heavy strokes (default true)
   *   opts.attributes TAG / SYMBOL / DESCRIPTION attributes on block inserts (default true)
   */
  function build(src, opts = {}) {
    opts = Object.assign({ symbols: 'blocks', sheet: true, colors: false, widths: true, attributes: true }, opts || {});
    let json = src instanceof PID.Doc ? src.toJSON() : src;
    if (!isObj(json)) json = PID.app && PID.app.doc ? PID.app.doc.toJSON() : PID.Model.defaultDoc();
    const d = new PID.Doc(json, { silent: true });
    const sh = d.sheet;
    const W = sh.width, H = sh.height;
    const warnings = [];
    // the project's own layers (js/layers-lib.js) become DXF layers of the same name
    const LL = PID.LayerLib, rules = LL.rules(d), userNames = LL.dxfNames(rules);
    const userLayers = rules.list.map(l => ({ key: `u:${l.id}`, name: userNames.get(l.id), color: nearestAci(l.color), locked: l.locked, desc: `Project layer “${l.name}”` }));
    const layerTable = LAYERS.concat(userLayers);
    const layerByKey = Object.fromEntries(layerTable.map(l => [l.key, l]));
    const left = LL.leftOut(d);
    if (left) warnings.push(`${left} item(s) on layers that are hidden or do not print were left out.`);
    if (opts.sheet !== false && LL.cloudsLeftOut(d)) warnings.push('The revision clouds were left out: their layer is hidden or does not print.');

    const svg = document.createElementNS(PID.svgNS, 'svg');
    svg.setAttribute('width', String(W));
    svg.setAttribute('height', String(H));
    svg.setAttribute('font-family', 'Arial, Helvetica, sans-serif');
    svg.style.cssText = 'position:absolute;left:0;top:0;overflow:visible;';
    const gs = PID.svg('g', { class: 'pid-sheet' });
    const gi = PID.svg('g', { class: 'pid-items' });
    svg.appendChild(gs);
    svg.appendChild(gi);
    offscreen().appendChild(svg);

    const used = new Map();     // layer key -> count
    const ltypes = new Map();   // name -> pattern (mm)
    const entities = [];        // top level
    const blocks = new Map();   // name -> {entities, attrs}
    const blockByKey = new Map();
    const inserts = [];
    const env0 = { unit: MM, widths: !!opts.widths, left: { images: 0 } }; // `left` is shared by the copies of env0
    env0.ltype = pattern => {
      const p = pattern.map(v => Math.max(0, Math.round(v * 100) / 100));
      const name = 'PID_' + p.map(v => String(Math.round(v * 100))).join('_');
      if (!ltypes.has(name)) ltypes.set(name, p);
      return name.slice(0, 31);
    };
    const toWorldOut = (x, y) => [x / MM, (H - y) / MM];
    const toVecWorld = (x, y) => [x, -y];

    try {
      if (opts.sheet !== false && PID.Sheet && typeof PID.Sheet.render === 'function') {
        try { PID.Sheet.render(d, gs, { shadow: false, export: true, paper: false }); } catch (e) { warnings.push('The sheet frame could not be rendered.'); gs.textContent = ''; }
      }
      PID.Render.renderStatic(d, gi, { jumps: true, output: true });
      svg.querySelectorAll('.hit, .handle, .selection-box, .paper, .sheet-paper, [data-role="paper"]').forEach(n => n.remove());

      const rootInv = invert(mat(svg.getScreenCTM()));

      // ---- item context
      const itemInfo = id => {
        const it = d.get(id);
        if (!it) return null;
        if (it.layer && userNames.has(it.layer)) {
          const k = `u:${it.layer}`;
          return { item: it, def: it.type === 'component' ? d.symbolDef(it) : undefined, layer: k, textLayer: k, own: true };
        }
        if (it.type === 'component') {
          const def = d.symbolDef(it);
          const key = componentLayer(def);
          return { item: it, def, layer: key, textLayer: 'symtext' };
        }
        if (it.type === 'pipe') return { item: it, layer: pipeLayer(it), textLayer: 'lineno' };
        if (it.type === 'text') return { item: it, layer: 'text', textLayer: 'text' };
        if (it.type === 'shape') return { item: it, layer: 'annotation', textLayer: 'annotation' };
        if (it.type === 'block') return { item: it, layer: 'tables', textLayer: 'tables' };
        return { item: it, layer: 'symbols', textLayer: 'symtext' };
      };
      const enter = (node, info) => {
        if (node.localName !== 'g' && node.localName !== 'text') return info;
        const cl = node.classList;
        if (node.localName === 'g' && cl.contains('item') && node.dataset && node.dataset.id) {
          return itemInfo(node.dataset.id) || info;
        }
        if (cl.contains('rev-clouds')) return { layer: 'revision', textLayer: 'revision' };
        if (info && info.item) {
          if (node.localName === 'text' && cl.contains('label') && !info.own) {
            return Object.assign({}, info, { layer: info.item.type === 'pipe' ? 'lineno' : info.item.type === 'component' ? 'tags' : info.textLayer, textLayer: info.item.type === 'pipe' ? 'lineno' : info.item.type === 'component' ? 'tags' : info.textLayer });
          }
          if (cl.contains('line') && info.item.type === 'pipe') return Object.assign({}, info, { role: 'pipeline' });
        }
        return info;
      };
      const sink = e => {
        const key = e.layer || 'symbols';
        e.layer = (layerByKey[key] || layerByKey.symbols).name;
        used.set(key, (used.get(key) || 0) + 1);
        entities.push(e);
      };
      const worldEnv = Object.assign({}, env0, { toOut: toWorldOut, toVec: toVecWorld, sink, enter });

      // sheet
      for (let c = gs.firstElementChild; c; c = c.nextElementSibling) collect(c, worldEnv, rootInv, { layer: 'sheet', textLayer: 'sheettext' });

      // items
      const blocksMode = opts.symbols !== 'exploded';
      for (let g = gi.firstElementChild; g; g = g.nextElementSibling) {
        const info = g.dataset && g.dataset.id ? itemInfo(g.dataset.id) : null;
        if (!info) { collect(g, worldEnv, rootInv, { layer: 'symbols', textLayer: 'symtext' }); continue; }
        const sym = info.item.type === 'component' ? Array.from(g.children).find(c => c.localName === 'g' && c.classList.contains('sym')) : null;
        if (!blocksMode || !sym) { collect(g, worldEnv, Object.assign([], rootInv), info); continue; }
        // ---- block insert
        const symScreen = mat(sym.getScreenCTM());
        const M = mul(rootInv, symScreen);               // local symbol -> world
        const L = [M[0], -M[1], -M[2], M[3]];            // F·A·F (y flipped on both sides)
        const sx = Math.hypot(L[0], L[1]);
        const rot = Math.atan2(L[1], L[0]);
        const sy = sx ? (L[0] * L[3] - L[1] * L[2]) / sx : 0;
        // reject shear (cannot be an INSERT)
        const exp = [-Math.sin(rot) * sy, Math.cos(rot) * sy];
        if (!sx || Math.abs(exp[0] - L[2]) > 1e-4 * sx || Math.abs(exp[1] - L[3]) > 1e-4 * sx) { collect(g, worldEnv, rootInv, info); continue; }
        // block geometry: everything inside .sym except text (text stays upright in world space)
        const bents = [];
        const blockEnv = Object.assign({}, env0, {
          toOut: (x, y) => [x / MM, -y / MM], toVec: toVecWorld, enter,
          sink: e => { e.layer = '0'; bents.push(e); },
          skip: node => node.localName === 'text',
        });
        const symInv = invert(symScreen);
        for (let c = sym.firstElementChild; c; c = c.nextElementSibling) collect(c, blockEnv, symInv, info);
        // everything else (texts inside the symbol, labels) in world space
        const restEnv = Object.assign({}, worldEnv, {
          skip: node => node !== sym && node.localName !== 'text' && node.localName !== 'g' && node.closest && node.closest('g.sym') === sym,
        });
        collect(g, restEnv, rootInv, info);
        if (!bents.length) continue;
        const sig = bents.map(e => JSON.stringify(e, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))).join('|');
        const key = `${info.item.symbol}|${sig}`;
        let name = blockByKey.get(key);
        if (!name) {
          const stem = blockName((info.def && info.def.id) || info.item.symbol);
          name = stem;
          for (let n = 2; blocks.has(name); n++) name = `${stem}_${n}`;
          blocks.set(name, { entities: bents, symbol: info.item.symbol });
          blockByKey.set(key, name);
        }
        const layerKey = info.layer;
        used.set(layerKey, (used.get(layerKey) || 0) + 1);
        inserts.push({
          name, layer: layerByKey[layerKey].name, p: toWorldOut(M[4], M[5]), sx, sy, rot: rot * 180 / Math.PI,
          attrs: opts.attributes ? [['TAG', info.item.tag || ''], ['SYMBOL', info.item.symbol || ''], ['DESCRIPTION', info.item.desc || (info.def && info.def.name) || '']] : null,
        });
      }
    } finally {
      svg.remove();
    }
    if (env0.left.images) warnings.push(`${env0.left.images} embedded image(s) in the title block or custom symbols were left out (DXF R12 cannot hold images).`);

    // ---- write
    const o = new Out();
    const Wmm = W / MM, Hmm = H / MM;
    // HEADER
    o.g(0, 'SECTION').g(2, 'HEADER');
    o.g(9, '$ACADVER').g(1, 'AC1009');
    o.g(9, '$DWGCODEPAGE').g(3, 'ANSI_1252');
    o.g(9, '$INSBASE').pt(10, 0, 0, 0);
    o.g(9, '$EXTMIN').pt(10, 0, 0, 0);
    o.g(9, '$EXTMAX').pt(10, Wmm, Hmm, 0);
    o.g(9, '$LIMMIN').pt(10, 0, 0);
    o.g(9, '$LIMMAX').pt(10, Wmm, Hmm);
    o.g(9, '$LTSCALE').g(40, 1);
    o.g(9, '$TEXTSTYLE').g(7, 'PID_ARIAL');
    o.g(9, '$CLAYER').g(8, '0');
    o.g(9, '$LUNITS').g(70, 2);
    o.g(9, '$LUPREC').g(70, 2);
    o.g(9, '$PDMODE').g(70, 0);
    o.g(0, 'ENDSEC');

    // TABLES
    o.g(0, 'SECTION').g(2, 'TABLES');
    // VPORT: open zoomed to the sheet
    o.g(0, 'TABLE').g(2, 'VPORT').g(70, 1);
    o.g(0, 'VPORT').g(2, '*ACTIVE').g(70, 0).pt(10, 0, 0).pt(11, 1, 1).pt(12, Wmm / 2, Hmm / 2).pt(13, 0, 0).pt(14, 1, 1).pt(15, 10, 10)
      .pt(16, 0, 0, 1).pt(17, 0, 0, 0).g(40, Hmm * 1.04).g(41, Wmm / Hmm).g(42, 50).g(43, 0).g(44, 0).g(50, 0).g(51, 0)
      .g(71, 0).g(72, 100).g(73, 1).g(74, 3).g(75, 0).g(76, 0).g(77, 0).g(78, 0);
    o.g(0, 'ENDTAB');
    // LTYPE
    o.g(0, 'TABLE').g(2, 'LTYPE').g(70, 1 + ltypes.size);
    o.g(0, 'LTYPE').g(2, 'CONTINUOUS').g(70, 0).g(3, 'Solid line').g(72, 65).g(73, 0).g(40, 0);
    ltypes.forEach((p, name) => {
      const total = p.reduce((s, v) => s + v, 0);
      o.g(0, 'LTYPE').g(2, name.slice(0, 31)).g(70, 0).g(3, p.map((v, i) => (i % 2 ? ' ' : '_').repeat(Math.max(1, Math.min(6, Math.round(v))))).join('')).g(72, 65).g(73, p.length).g(40, total);
      p.forEach((v, i) => o.g(49, i % 2 ? -v : (v < 0.05 ? 0 : v)));
    });
    o.g(0, 'ENDTAB');
    // LAYER
    const layerList = layerTable.filter(l => used.has(l.key));
    o.g(0, 'TABLE').g(2, 'LAYER').g(70, 1 + layerList.length);
    o.g(0, 'LAYER').g(2, '0').g(70, 0).g(62, 7).g(6, 'CONTINUOUS');
    for (const l of layerList) o.g(0, 'LAYER').g(2, l.name).g(70, l.locked ? 4 : 0).g(62, opts.colors ? l.color : 7).g(6, 'CONTINUOUS');
    o.g(0, 'ENDTAB');
    // STYLE
    o.g(0, 'TABLE').g(2, 'STYLE').g(70, 3);
    o.g(0, 'STYLE').g(2, 'STANDARD').g(70, 0).g(40, 0).g(41, 1).g(50, 0).g(71, 0).g(42, 2.5).g(3, 'txt').g(4, '');
    o.g(0, 'STYLE').g(2, 'PID_ARIAL').g(70, 0).g(40, 0).g(41, 1).g(50, 0).g(71, 0).g(42, 2.5).g(3, 'arial.ttf').g(4, '');
    o.g(0, 'STYLE').g(2, 'PID_ARIAL_BOLD').g(70, 0).g(40, 0).g(41, 1).g(50, 0).g(71, 0).g(42, 2.5).g(3, 'arialbd.ttf').g(4, '');
    o.g(0, 'ENDTAB');
    // APPID
    o.g(0, 'TABLE').g(2, 'APPID').g(70, 1);
    o.g(0, 'APPID').g(2, 'ACAD').g(70, 0);
    o.g(0, 'ENDTAB');
    o.g(0, 'ENDSEC');

    // BLOCKS
    o.g(0, 'SECTION').g(2, 'BLOCKS');
    blocks.forEach((b, name) => {
      o.g(0, 'BLOCK').g(8, '0').g(2, name).g(70, opts.attributes ? 2 : 0).pt(10, 0, 0, 0).g(3, name);
      for (const e of b.entities) writeEntity(o, e, '0');
      if (opts.attributes) {
        ['TAG', 'SYMBOL', 'DESCRIPTION'].forEach((t, i) => {
          o.g(0, 'ATTDEF').g(8, '0').pt(10, 0, -i * 3, 0).g(40, 2.5).g(1, '').g(3, t.charAt(0) + t.slice(1).toLowerCase()).g(2, t).g(70, 1).g(7, 'PID_ARIAL');
        });
      }
      o.g(0, 'ENDBLK').g(8, '0');
    });
    o.g(0, 'ENDSEC');

    // ENTITIES (sheet + items in drawing order; inserts after their own texts is fine for CAD)
    o.g(0, 'SECTION').g(2, 'ENTITIES');
    let count = 0;
    for (const e of entities) count += writeEntity(o, e);
    for (const ins of inserts) {
      o.g(0, 'INSERT').g(8, ins.layer);
      if (ins.attrs) o.g(66, 1);
      o.g(2, ins.name).pt(10, ins.p[0], ins.p[1], 0);
      if (Math.abs(ins.sx - 1) > 1e-6) o.g(41, ins.sx);
      if (Math.abs(ins.sy - 1) > 1e-6) o.g(42, ins.sy);
      const r = ((ins.rot % 360) + 360) % 360;
      if (r > 1e-6 && Math.abs(r - 360) > 1e-6) o.g(50, r);
      if (ins.attrs) {
        ins.attrs.forEach(([tag, value], i) => {
          o.g(0, 'ATTRIB').g(8, ins.layer).pt(10, ins.p[0], ins.p[1] - i * 3, 0).g(40, 2.5).g(1, encodeText(value)).g(2, tag).g(70, 1).g(7, 'PID_ARIAL');
        });
        o.g(0, 'SEQEND').g(8, ins.layer);
      }
      count++;
    }
    o.g(0, 'ENDSEC');
    o.g(0, 'EOF');

    const layers = layerList.map(l => ({ name: l.name, key: l.key, color: opts.colors ? l.color : 7, rgb: ACI_RGB[opts.colors ? l.color : 7] || '#888', count: used.get(l.key), desc: l.desc }));
    return {
      text: o.toString(), layers, warnings,
      stats: { entities: count, blocks: blocks.size, inserts: inserts.length, layers: layerList.length + 1, ltypes: ltypes.size + 1, width: Wmm, height: Hmm },
    };
  }

  /* ================================================================================================================
   * Reader + structure validator
   * ============================================================================================================== */

  function pairs(text) {
    const lines = String(text).split(/\r\n|\r|\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const out = [];
    const errors = [];
    if (lines.length % 2) errors.push('odd number of lines (group code without value)');
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const c = lines[i].trim();
      if (!/^-?\d+$/.test(c)) { errors.push(`line ${i + 1}: group code "${c.slice(0, 20)}" is not an integer`); if (errors.length > 20) break; continue; }
      out.push([+c, lines[i + 1].replace(/^\s+/, ''), i + 1]);
    }
    return { pairs: out, errors };
  }
  const isNumCode = c => (c >= 10 && c <= 59) || (c >= 60 && c <= 79) || (c >= 90 && c <= 99) || (c >= 140 && c <= 147) || (c >= 170 && c <= 175) || (c >= 210 && c <= 239) || (c >= 1010 && c <= 1071);

  /** Generic reader: sections -> records ({type, codes:[[code, value]]}); POLYLINE vertices and INSERT attributes attached. */
  function parse(text) {
    const { pairs: P } = pairs(text);
    const res = { header: {}, tables: {}, blocks: {}, entities: [], sections: [] };
    let i = 0;
    const rec = () => {
      const type = P[i][1];
      const r = { type, codes: [] };
      i++;
      while (i < P.length && P[i][0] !== 0) { r.codes.push([P[i][0], P[i][1]]); i++; }
      r.get = c => { const p = r.codes.find(x => x[0] === c); return p ? p[1] : undefined; };
      r.layer = r.get(8);
      return r;
    };
    const entityList = (end) => {
      const list = [];
      while (i < P.length && !(P[i][0] === 0 && end.indexOf(P[i][1]) >= 0)) {
        if (P[i][0] !== 0) { i++; continue; }
        const r = rec();
        if (r.type === 'POLYLINE') {
          r.vertices = [];
          while (i < P.length && P[i][0] === 0 && P[i][1] === 'VERTEX') r.vertices.push(rec());
          if (i < P.length && P[i][1] === 'SEQEND') rec();
        } else if (r.type === 'INSERT' && r.get(66) === '1') {
          r.attribs = [];
          while (i < P.length && P[i][0] === 0 && P[i][1] === 'ATTRIB') r.attribs.push(rec());
          if (i < P.length && P[i][1] === 'SEQEND') rec();
        }
        list.push(r);
      }
      return list;
    };
    while (i < P.length) {
      if (P[i][0] === 0 && P[i][1] === 'SECTION') {
        i++;
        const name = P[i] && P[i][0] === 2 ? P[i][1] : '';
        i++;
        res.sections.push(name);
        if (name === 'HEADER') {
          let v = null;
          while (i < P.length && !(P[i][0] === 0 && P[i][1] === 'ENDSEC')) {
            if (P[i][0] === 9) { v = P[i][1]; res.header[v] = []; } else if (v) res.header[v].push(P[i][1]);
            i++;
          }
        } else if (name === 'TABLES') {
          while (i < P.length && !(P[i][0] === 0 && P[i][1] === 'ENDSEC')) {
            if (P[i][0] === 0 && P[i][1] === 'TABLE') {
              i++;
              const tn = P[i] && P[i][0] === 2 ? P[i][1] : '';
              const list = [];
              while (i < P.length && !(P[i][0] === 0 && P[i][1] === 'ENDTAB')) {
                if (P[i][0] === 0) list.push(rec()); else i++;
              }
              res.tables[tn] = list.map(r => Object.assign(r, { name: r.get(2) }));
            }
            i++;
          }
        } else if (name === 'BLOCKS') {
          while (i < P.length && !(P[i][0] === 0 && P[i][1] === 'ENDSEC')) {
            if (P[i][0] === 0 && P[i][1] === 'BLOCK') {
              const b = rec();
              b.name = b.get(2);
              b.entities = entityList(['ENDBLK', 'ENDSEC']);
              res.blocks[b.name] = b;
              if (i < P.length && P[i][1] === 'ENDBLK') rec();
            } else i++;
          }
        } else if (name === 'ENTITIES') {
          res.entities = entityList(['ENDSEC']);
        } else {
          while (i < P.length && !(P[i][0] === 0 && P[i][1] === 'ENDSEC')) i++;
        }
        i++;
      } else i++;
    }
    return res;
  }

  /** Structural check of an ASCII DXF: sections, tables, blocks, sequences and references. */
  function validate(text) {
    const errors = [], warnings = [];
    const { pairs: P, errors: pe } = pairs(text);
    errors.push(...pe);
    if (!P.length) return { ok: false, errors: ['empty file'], warnings, counts: {} };
    // numeric values
    let bad = 0;
    for (const [c, v, ln] of P) {
      if (isNumCode(c) && !isFinite(parseFloat(v))) { if (bad++ < 5) errors.push(`line ${ln + 1}: value "${v.slice(0, 20)}" of group ${c} is not a number`); }
    }
    // section structure
    let open = null;
    const sections = [];
    for (let i = 0; i < P.length; i++) {
      const [c, v] = P[i];
      if (c !== 0) continue;
      if (v === 'SECTION') {
        if (open) errors.push(`section ${open} is not closed before the next SECTION`);
        const n = P[i + 1];
        if (!n || n[0] !== 2) errors.push('SECTION without a name (group 2)');
        open = n ? n[1] : '?';
        sections.push(open);
      } else if (v === 'ENDSEC') {
        if (!open) errors.push('ENDSEC without SECTION');
        open = null;
      } else if (v === 'EOF') {
        if (open) errors.push(`section ${open} is not closed at EOF`);
        if (i !== P.length - 1) warnings.push('data after EOF');
      }
    }
    if (open) errors.push(`section ${open} is not closed`);
    if (!P.length || P[P.length - 1][0] !== 0 || P[P.length - 1][1] !== 'EOF') errors.push('file does not end with 0 / EOF');
    if (sections.indexOf('ENTITIES') < 0) errors.push('no ENTITIES section');
    const known = ['HEADER', 'CLASSES', 'TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS', 'THUMBNAILIMAGE'];
    sections.filter(s => known.indexOf(s) < 0).forEach(s => warnings.push(`unknown section ${s}`));

    const doc = parse(text);
    const names = t => new Set((doc.tables[t] || []).map(r => r.name).filter(Boolean).map(s => s.toUpperCase()));
    const layers = names('LAYER'), ltypes = names('LTYPE'), styles = names('STYLE');
    ltypes.add('BYLAYER'); ltypes.add('BYBLOCK'); ltypes.add('CONTINUOUS');
    styles.add('STANDARD');
    // table record counts
    if (doc.sections.indexOf('TABLES') >= 0) {
      for (const tn of Object.keys(doc.tables)) {
        const list = doc.tables[tn];
        if (list.some(r => r.type !== tn)) errors.push(`table ${tn} contains records of another type`);
        const seen = new Set();
        list.forEach(r => { const n = (r.name || '').toUpperCase(); if (seen.has(n)) errors.push(`duplicate ${tn} entry ${r.name}`); seen.add(n); });
      }
    }
    const blockNames = new Set(Object.keys(doc.blocks).map(s => s.toUpperCase()));
    const counts = { entities: doc.entities.length, byType: {}, byLayer: {}, blocks: blockNames.size, layers: layers.size, ltypes: ltypes.size - 3 };
    const checkEnt = (e, where) => {
      const lay = (e.get(8) || '').toUpperCase();
      if (!lay) errors.push(`${e.type} ${where} has no layer`);
      else if (layers.size && !layers.has(lay)) errors.push(`${e.type} ${where} uses layer ${e.get(8)} missing from the LAYER table`);
      const lt = e.get(6);
      if (lt && !ltypes.has(lt.toUpperCase())) errors.push(`${e.type} ${where} uses line type ${lt} missing from the LTYPE table`);
      if (e.type === 'TEXT' || e.type === 'ATTRIB' || e.type === 'ATTDEF') {
        const st = e.get(7);
        if (st && !styles.has(st.toUpperCase())) errors.push(`${e.type} ${where} uses text style ${st} missing from the STYLE table`);
        if (!(parseFloat(e.get(40)) > 0)) errors.push(`${e.type} ${where} has no text height`);
      }
      if (e.type === 'POLYLINE') {
        if (!e.vertices || e.vertices.length < 2) errors.push(`POLYLINE ${where} has fewer than 2 vertices`);
      }
      if (e.type === 'INSERT') {
        const n = (e.get(2) || '').toUpperCase();
        if (!blockNames.has(n)) errors.push(`INSERT ${where} references missing block ${e.get(2)}`);
      }
      if (e.type === 'CIRCLE' && !(parseFloat(e.get(40)) > 0)) errors.push(`CIRCLE ${where} has no radius`);
      if (e.type === 'VERTEX' || e.type === 'SEQEND' || e.type === 'ATTRIB') errors.push(`${e.type} ${where} outside a POLYLINE / INSERT sequence`);
    };
    doc.entities.forEach((e, k) => {
      counts.byType[e.type] = (counts.byType[e.type] || 0) + 1;
      const lay = e.get(8) || '';
      counts.byLayer[lay] = (counts.byLayer[lay] || 0) + 1;
      checkEnt(e, `#${k + 1}`);
    });
    Object.values(doc.blocks).forEach(b => {
      if (!b.name) errors.push('BLOCK without a name');
      b.entities.forEach((e, k) => { if (e.type !== 'ATTDEF') checkEnt(e, `#${k + 1} in block ${b.name}`); });
    });
    // raw sequence check (POLYLINE ... VERTEX ... SEQEND)
    let inPoly = false, inIns = false;
    for (let i = 0; i < P.length; i++) {
      const [c, v] = P[i];
      if (c !== 0) continue;
      if (v === 'POLYLINE') { if (inPoly || inIns) errors.push(`POLYLINE at line ${P[i][2]} starts inside another sequence`); inPoly = true; }
      else if (v === 'VERTEX') { if (!inPoly) errors.push(`VERTEX at line ${P[i][2]} outside a POLYLINE`); }
      else if (v === 'ATTRIB') { if (!inIns) errors.push(`ATTRIB at line ${P[i][2]} outside an INSERT with attributes`); }
      else if (v === 'SEQEND') { if (!inPoly && !inIns) errors.push(`SEQEND at line ${P[i][2]} without a sequence`); inPoly = inIns = false; }
      else {
        if (inPoly || inIns) { errors.push(`sequence before line ${P[i][2]} is not closed with SEQEND`); inPoly = inIns = false; }
        if (v === 'INSERT') {
          // attributes follow flag 66 = 1
          for (let k = i + 1; k < P.length && P[k][0] !== 0; k++) if (P[k][0] === 66 && P[k][1].trim() === '1') inIns = true;
        }
      }
      if (errors.length > 40) break;
    }
    return { ok: errors.length === 0, errors: Array.from(new Set(errors)), warnings, counts };
  }

  PID.Exchange = PID.Exchange || {};
  PID.Exchange.DXF = { build, validate, parse, LAYERS, ACI_RGB, _flattenPath: flattenPath, _triangulate: triangulate };
})(window.PID);
