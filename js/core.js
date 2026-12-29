/* P&ID Designer — core.js (foundation)
 * PID namespace, utilities, Emitter + bus, SVG helper, Geom, Symbols (registry + renderer), LineTypes,
 * SheetSizes, Commands (keyboard shortcuts) and UI helpers (dialogs, menus, toasts, icons).
 * Classic script — no modules, no dependencies. See ARCHITECTURE.md §2.
 */
window.PID = window.PID || {};
(function (PID) {
  'use strict';

  /* ================================================================================================================
   * 2.1 Basics
   * ============================================================================================================== */

  PID.version = '1.1.0-test.1';
  PID.MM = 3.7795275591; // world units per mm
  PID.svgNS = 'http://www.w3.org/2000/svg';
  PID.xlinkNS = 'http://www.w3.org/1999/xlink';
  PID.app = PID.app || { doc: null, project: null };

  const uidSeen = new Set();
  let uidStamp = '';
  /** Unique id: '<prefix>_<time36>_<rand4>' (e.g. 'i_lq3k9x_4f2a'). Unique within the session. */
  PID.uid = function (prefix = 'i') {
    const t = Date.now().toString(36);
    if (t !== uidStamp) { uidStamp = t; uidSeen.clear(); }
    let r;
    do { r = Math.floor(Math.random() * 1679616).toString(36).padStart(4, '0'); } while (uidSeen.has(r));
    uidSeen.add(r);
    return `${prefix}_${t}_${r}`;
  };

  /** Deep clone of JSON-safe data. */
  PID.clone = function (obj) {
    if (obj === undefined) return undefined;
    if (obj === null || typeof obj !== 'object') return obj;
    return JSON.parse(JSON.stringify(obj));
  };

  /** Trailing-edge debounce. The returned function has .cancel(), .flush() and .pending(). */
  PID.debounce = function (fn, ms = 100) {
    let timer = null, lastArgs = null, lastThis = null;
    const run = () => { timer = null; const a = lastArgs, t = lastThis; lastArgs = lastThis = null; fn.apply(t, a || []); };
    const d = function (...args) {
      lastArgs = args; lastThis = this;
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    };
    d.cancel = () => { clearTimeout(timer); timer = null; lastArgs = lastThis = null; };
    d.flush = () => { if (timer) { clearTimeout(timer); run(); } };
    d.pending = () => timer !== null;
    return d;
  };

  /** Throttle with leading and trailing calls. The returned function has .cancel(). */
  PID.throttle = function (fn, ms = 100) {
    let last = 0, timer = null, lastArgs = null, lastThis = null;
    const t = function (...args) {
      const now = Date.now();
      const wait = ms - (now - last);
      lastArgs = args; lastThis = this;
      if (wait <= 0) {
        clearTimeout(timer); timer = null;
        last = now;
        fn.apply(lastThis, lastArgs);
      } else if (!timer) {
        timer = setTimeout(() => { timer = null; last = Date.now(); fn.apply(lastThis, lastArgs); }, wait);
      }
    };
    t.cancel = () => { clearTimeout(timer); timer = null; };
    return t;
  };

  const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  PID.escapeHTML = function (s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => HTML_ESC[c]);
  };

  const pad2 = n => String(n).padStart(2, '0');
  /** 'YYYY-MM-DD' (local time). */
  PID.fmtDay = function (ts = Date.now()) {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };
  /** 'YYYY-MM-DD HH:MM' (local time). */
  PID.fmtDate = function (ts) {
    if (ts === null || ts === undefined || ts === '') return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return `${PID.fmtDay(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  /** Human relative time: 'just now', '5 min ago', '3 h ago', 'yesterday', '4 days ago', else the date. */
  PID.fmtRelative = function (ts) {
    if (!ts) return '';
    const t = new Date(ts).getTime();
    if (isNaN(t)) return '';
    const s = (Date.now() - t) / 1000;
    if (s < 45) return 'just now';
    if (s < 90) return '1 min ago';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    const days = Math.floor(h / 24);
    if (days < 2) return 'yesterday';
    if (days < 7) return `${days} days ago`;
    return PID.fmtDay(t);
  };

  PID.clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  /** Round to a step (default 1) without floating-point noise. */
  PID.round = function (v, step = 1) {
    if (!step) return v;
    return parseFloat((Math.round(v / step) * step).toFixed(10));
  };
  /** Compact number formatting for SVG attributes: max `digits` decimals, no trailing zeros, no '-0'. */
  PID.fmt = function (n, digits = 3) {
    if (typeof n !== 'number' || !isFinite(n)) return String(n);
    const s = n.toFixed(digits);
    const out = s.indexOf('.') >= 0 ? s.replace(/\.?0+$/, '') : s;
    return out === '-0' ? '0' : out;
  };

  // Helvetica/Arial advance widths (1/1000 em) for ASCII 32..126 — used to estimate text extents without the DOM.
  const ARIAL_W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500,
    667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556,
    556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500,
    500, 500, 334, 260, 334, 584];
  /** Estimated rendered width of a single line of Arial text. */
  PID.textWidth = function (str, size = 10, bold = false) {
    const s = String(str === null || str === undefined ? '' : str);
    let w = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      w += (c >= 32 && c <= 126) ? ARIAL_W[c - 32] : 556;
    }
    return w / 1000 * size * (bold ? 1.07 : 1);
  };

  /* ---------------------------------------------- Emitter ---------------------------------------------------- */

  class Emitter {
    constructor() { this._listeners = new Map(); }
    /** Subscribe; returns an unsubscribe function. */
    on(evt, fn) {
      if (typeof fn !== 'function') return () => {};
      let list = this._listeners.get(evt);
      if (!list) this._listeners.set(evt, (list = []));
      list.push(fn);
      return () => this.off(evt, fn);
    }
    /** Unsubscribe one listener, or all listeners of `evt` when fn is omitted. */
    off(evt, fn) {
      if (!fn) { this._listeners.delete(evt); return; }
      const list = this._listeners.get(evt);
      if (!list) return;
      const i = list.findIndex(l => l === fn || l._orig === fn);
      if (i >= 0) list.splice(i, 1);
    }
    once(evt, fn) {
      const wrap = (...args) => { this.off(evt, wrap); fn(...args); };
      wrap._orig = fn;
      return this.on(evt, wrap);
    }
    /** Calls listeners synchronously in subscription order. A failing listener is logged and does not stop others. */
    emit(evt, ...args) {
      const list = this._listeners.get(evt);
      if (!list || !list.length) return;
      for (const fn of list.slice()) {
        try { fn(...args); } catch (e) { console.error(`[PID] listener for "${evt}" failed:`, e); }
      }
    }
    listenerCount(evt) { const l = this._listeners.get(evt); return l ? l.length : 0; }
  }
  PID.Emitter = Emitter;
  PID.bus = PID.bus || new Emitter();

  /* ---------------------------------------------- SVG helper ------------------------------------------------- */

  /** Create an SVG element. Attributes with null/undefined are skipped; numbers are compacted with PID.fmt. */
  PID.svg = function (tag, attrs = {}, children = []) {
    const el = document.createElementNS(PID.svgNS, tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v === null || v === undefined) continue;
        if (k === 'text') { el.textContent = String(v); continue; }
        if (k === 'style' && typeof v === 'object') { setStyles(el, v); continue; }
        if (k === 'xlink:href') { el.setAttributeNS(PID.xlinkNS, 'xlink:href', String(v)); continue; }
        el.setAttribute(k, typeof v === 'number' ? PID.fmt(v) : String(v));
      }
    }
    appendChildren(el, children);
    return el;
  };

  function setStyles(el, obj) {
    for (const k in obj) {
      const v = obj[k];
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('--') || k.includes('-')) el.style.setProperty(k, String(v));
      else el.style[k] = String(v);
    }
  }
  function appendChildren(el, children) {
    if (children === null || children === undefined || children === false) return;
    if (!Array.isArray(children)) children = [children];
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      if (Array.isArray(c)) appendChildren(el, c);
      else if (c instanceof Node) el.appendChild(c);
      else el.appendChild(document.createTextNode(String(c)));
    }
  }

  /* ================================================================================================================
   * 2.2 Geometry
   * ============================================================================================================== */

  const EPS = 1e-9;
  const px = p => (Array.isArray(p) ? p[0] : p.x);
  const py = p => (Array.isArray(p) ? p[1] : p.y);
  /** A point usable both as [x,y] and {x,y}. */
  const dualPt = (x, y) => { const a = [x, y]; a.x = x; a.y = y; return a; };
  const clean = v => (Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v);

  function cosSinDeg(deg) {
    const d = ((deg % 360) + 360) % 360;
    if (d === 0) return [1, 0];
    if (d === 90) return [0, 1];
    if (d === 180) return [-1, 0];
    if (d === 270) return [0, -1];
    const r = d * Math.PI / 180;
    return [Math.cos(r), Math.sin(r)];
  }

  const Geom = {
    identity: () => [1, 0, 0, 1, 0, 0],
    /** m1 · m2 (m2 is applied first). Accepts more than two matrices: multiply(a, b, c) = a·b·c. */
    multiply(m1, m2, ...rest) {
      const [a1, b1, c1, d1, e1, f1] = m1, [a2, b2, c2, d2, e2, f2] = m2;
      const r = [a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1];
      return rest.length ? Geom.multiply(r, ...rest) : r;
    },
    translate: (tx, ty = 0) => [1, 0, 0, 1, tx, ty],
    /** Rotation in degrees, clockwise on screen (same as SVG rotate()), about (cx, cy). */
    rotate(deg, cx = 0, cy = 0) {
      const [c, s] = cosSinDeg(deg);
      const m = [c, s, -s, c, 0, 0];
      if (!cx && !cy) return m;
      return Geom.multiply(Geom.translate(cx, cy), m, Geom.translate(-cx, -cy));
    },
    scale: (sx, sy = sx) => [sx, 0, 0, sy, 0, 0],
    invert(m) {
      const [a, b, c, d, e, f] = m;
      const det = a * d - b * c;
      if (Math.abs(det) < 1e-12) return Geom.identity();
      return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
    },
    /** Transform a point. apply(m, x, y) or apply(m, pt) with pt = {x,y} | [x,y]. */
    apply(m, x, y) {
      if (typeof x === 'object' && x !== null) { y = py(x); x = px(x); }
      return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
    },
    toSVG: m => `matrix(${m.map(v => PID.fmt(clean(v), 6)).join(',')})`,

    /** Local symbol space -> world for a component item. */
    itemMatrix(item, def) {
      def = def || (PID.Symbols.get(item.symbol) || PID.Symbols.missing(item.symbol));
      const s = +item.scale || 1;
      const m = Geom.multiply(
        Geom.translate(+item.x || 0, +item.y || 0),
        Geom.rotate(+item.rot || 0),
        Geom.scale(s * (item.flipX ? -1 : 1), s * (item.flipY ? -1 : 1)),
        Geom.translate(-(def.w || 0) / 2, -(def.h || 0) / 2));
      return m.map(clean);
    },
    /** Port direction after the item's flip + rotation (rotation rounded to multiples of 90°). */
    rotateDir(dir, item) {
      if (!dir || dir === 'any') return 'any';
      const v = Geom.dirVector(dir);
      let x = v.x * (item && item.flipX ? -1 : 1), y = v.y * (item && item.flipY ? -1 : 1);
      const q = ((Math.round((+(item && item.rot) || 0) / 90) % 4) + 4) % 4;
      for (let i = 0; i < q; i++) { const t = x; x = -y; y = t; }
      return Geom.vectorDir(x, y);
    },
    dirVector(dir) {
      switch (dir) {
        case 'N': return { x: 0, y: -1 };
        case 'E': return { x: 1, y: 0 };
        case 'S': return { x: 0, y: 1 };
        case 'W': return { x: -1, y: 0 };
        default: return { x: 0, y: 0 };
      }
    },
    /** Nearest compass direction of a vector ('any' for a zero vector). */
    vectorDir(x, y) {
      if (Math.abs(x) < EPS && Math.abs(y) < EPS) return 'any';
      if (Math.abs(x) >= Math.abs(y)) return x > 0 ? 'E' : 'W';
      return y > 0 ? 'S' : 'N';
    },
    oppositeDir: dir => ({ N: 'S', S: 'N', E: 'W', W: 'E' }[dir] || 'any'),

    /** Bounding box of points given as [x,y] or {x,y}. Returns null for an empty list. */
    bboxOfPoints(pts) {
      if (!pts || !pts.length) return null;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts) {
        const x = px(p), y = py(p);
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    },
    unionBox(a, b) {
      if (!a) return b ? { ...b } : null;
      if (!b) return { ...a };
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
    },
    expandBox: (b, pad) => (b ? { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad } : null),
    boxContains: (b, pt) => !!b && px(pt) >= b.x && px(pt) <= b.x + b.w && py(pt) >= b.y && py(pt) <= b.y + b.h,
    boxesIntersect: (a, b) => !!a && !!b && a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h,
    /** Transform a box by a matrix -> axis-aligned bbox of the 4 transformed corners. */
    transformBox(b, m) {
      return Geom.bboxOfPoints([[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]]
        .map(p => Geom.apply(m, p[0], p[1])));
    },

    dist: (a, b) => Math.hypot(px(b) - px(a), py(b) - py(a)),
    /** Distance from p to segment ab with projection info: {d, t (0..1), x, y (closest point)}. */
    distToSegment(p, a, b) {
      const ax = px(a), ay = py(a), bx = px(b), by = py(b), x = px(p), y = py(p);
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 < EPS ? 0 : ((x - ax) * dx + (y - ay) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const cx = ax + t * dx, cy = ay + t * dy;
      return { d: Math.hypot(x - cx, y - cy), t, x: cx, y: cy };
    },
    /** Intersection of segments ab and cd: {x, y, t (on ab), u (on cd)} or null. */
    segmentIntersection(a, b, c, d) {
      const x1 = px(a), y1 = py(a), x2 = px(b), y2 = py(b), x3 = px(c), y3 = py(c), x4 = px(d), y4 = py(d);
      const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
      if (Math.abs(den) < EPS) return null;
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
      const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
      if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
      return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1), t, u };
    },
    snap: (v, grid) => (grid > 0 ? PID.round(v, grid) : v),
    snapPt: (pt, grid) => ({ x: Geom.snap(px(pt), grid), y: Geom.snap(py(pt), grid) }),

    /** Remove consecutive duplicates and collinear middle points. Keeps the input point format. */
    simplifyPolyline(pts) {
      if (!pts || pts.length < 2) return pts ? pts.slice() : [];
      const out = [];
      for (const p of pts) {
        const last = out[out.length - 1];
        if (last && Math.abs(px(last) - px(p)) < 1e-6 && Math.abs(py(last) - py(p)) < 1e-6) continue;
        out.push(p);
      }
      let changed = true;
      while (changed && out.length > 2) {
        changed = false;
        for (let i = 1; i < out.length - 1; i++) {
          const a = out[i - 1], b = out[i], c = out[i + 1];
          const cross = (px(b) - px(a)) * (py(c) - py(a)) - (py(b) - py(a)) * (px(c) - px(a));
          const scale = Math.max(1, Geom.dist(a, b), Geom.dist(b, c));
          if (Math.abs(cross) / scale < 1e-6) { out.splice(i, 1); changed = true; break; }
        }
      }
      if (out.length === 1) out.push(pts[pts.length - 1]);
      return out;
    },
    polylineLength(pts) {
      let L = 0;
      for (let i = 1; i < (pts ? pts.length : 0); i++) L += Geom.dist(pts[i - 1], pts[i]);
      return L;
    },
    /** Point at distance `len` along a polyline: {x, y, angle (deg), seg}. Clamped to the ends. */
    pointAtLength(pts, len) {
      if (!pts || !pts.length) return { x: 0, y: 0, angle: 0, seg: 0 };
      if (pts.length === 1) return { x: px(pts[0]), y: py(pts[0]), angle: 0, seg: 0 };
      let acc = 0;
      len = Math.max(0, len);
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const l = Geom.dist(a, b);
        if (acc + l >= len || i === pts.length - 1) {
          const t = l > EPS ? Math.min(1, (len - acc) / l) : 0;
          return {
            x: px(a) + (px(b) - px(a)) * t, y: py(a) + (py(b) - py(a)) * t,
            angle: Math.atan2(py(b) - py(a), px(b) - px(a)) * 180 / Math.PI, seg: i - 1,
          };
        }
        acc += l;
      }
      return { x: px(pts[0]), y: py(pts[0]), angle: 0, seg: 0 };
    },
    /** Longest segment: {i, a, b, len, horizontal, vertical}; a/b usable as [x,y] or {x,y}. */
    longestSegment(pts) {
      let best = null;
      for (let i = 1; i < (pts ? pts.length : 0); i++) {
        const len = Geom.dist(pts[i - 1], pts[i]);
        if (!best || len > best.len + 1e-9) best = { i: i - 1, len };
      }
      if (!best) return null;
      const a = pts[best.i], b = pts[best.i + 1];
      return {
        i: best.i, a: dualPt(px(a), py(a)), b: dualPt(px(b), py(b)), len: best.len,
        horizontal: Math.abs(py(a) - py(b)) < 1e-6, vertical: Math.abs(px(a) - px(b)) < 1e-6,
      };
    },

    parsePath, transformPath, pathBBox,
    /** Sample points along an SVG arc given in endpoint form (used for bboxes). */
    arcPoints,
  };
  PID.Geom = Geom;

  /* ---------------------------------------- SVG path parsing ------------------------------------------------- */

  const PATH_ARGC = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  const NUM_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;

  /** Tokenise path data as written (relative commands kept); handles implicit repeats and compact arc flags. */
  function parsePathRaw(d) {
    const out = [];
    const s = String(d || '');
    const n = s.length;
    let i = 0, cmd = null;
    const skip = () => { while (i < n && /[\s,]/.test(s[i])) i++; };
    const readNum = () => {
      skip();
      NUM_RE.lastIndex = i;
      const m = NUM_RE.exec(s);
      if (!m) return null;
      i = NUM_RE.lastIndex;
      return parseFloat(m[0]);
    };
    const readFlag = () => {
      skip();
      const c = s[i];
      if (c === '0' || c === '1') { i++; return +c; }
      return null;
    };
    for (;;) {
      skip();
      if (i >= n) break;
      const c = s[i];
      if (/[A-Za-z]/.test(c)) {
        if (PATH_ARGC[c.toUpperCase()] === undefined) break;
        cmd = c; i++;
        if (c === 'Z' || c === 'z') { out.push({ cmd: c, args: [] }); continue; }
      } else if (!cmd || cmd === 'Z' || cmd === 'z') {
        break; // numbers without a command — malformed
      }
      const U = cmd.toUpperCase();
      const argc = PATH_ARGC[U];
      const args = [];
      for (let k = 0; k < argc; k++) {
        const v = (U === 'A' && (k === 3 || k === 4)) ? readFlag() : readNum();
        if (v === null) return out;
        args.push(v);
      }
      out.push({ cmd, args });
      if (U === 'M') cmd = cmd === 'M' ? 'L' : 'l'; // subsequent pairs after moveto are lineto
    }
    return out;
  }

  /** Parse path data into absolute commands [{cmd, args}] (H/V/S/T/A kept as such, all absolute). */
  function parsePath(d) {
    const out = [];
    let cx = 0, cy = 0, sx = 0, sy = 0;
    for (const { cmd, args } of parsePathRaw(d)) {
      const U = cmd.toUpperCase();
      const rel = cmd !== U;
      const a = args.slice();
      switch (U) {
        case 'M':
          if (rel) { a[0] += cx; a[1] += cy; }
          cx = sx = a[0]; cy = sy = a[1];
          break;
        case 'L': case 'T':
          if (rel) { a[0] += cx; a[1] += cy; }
          cx = a[0]; cy = a[1];
          break;
        case 'H': if (rel) a[0] += cx; cx = a[0]; break;
        case 'V': if (rel) a[0] += cy; cy = a[0]; break;
        case 'C':
          if (rel) for (let k = 0; k < 6; k += 2) { a[k] += cx; a[k + 1] += cy; }
          cx = a[4]; cy = a[5];
          break;
        case 'S': case 'Q':
          if (rel) for (let k = 0; k < 4; k += 2) { a[k] += cx; a[k + 1] += cy; }
          cx = a[2]; cy = a[3];
          break;
        case 'A':
          if (rel) { a[5] += cx; a[6] += cy; }
          cx = a[5]; cy = a[6];
          break;
        case 'Z': cx = sx; cy = sy; break;
      }
      out.push({ cmd: U, args: a });
    }
    return out;
  }

  /** New radii/rotation of an elliptical arc under the linear part of m (exact for any affine map). */
  function transformArcParams(rx, ry, angleDeg, m) {
    const [a, b, c, d] = m;
    const phi = angleDeg * Math.PI / 180, cs = Math.cos(phi), sn = Math.sin(phi);
    // M = L · R(phi) · diag(rx, ry)
    const m00 = a * rx * cs + c * rx * sn, m10 = b * rx * cs + d * rx * sn;
    const m01 = -a * ry * sn + c * ry * cs, m11 = -b * ry * sn + d * ry * cs;
    const E = m00 * m00 + m01 * m01, F = m00 * m10 + m01 * m11, G = m10 * m10 + m11 * m11;
    const avg = (E + G) / 2, dif = (E - G) / 2, rad = Math.sqrt(dif * dif + F * F);
    const nrx = Math.sqrt(avg + rad), nry = Math.sqrt(Math.max(0, avg - rad));
    const rot = rad < 1e-12 ? 0 : 0.5 * Math.atan2(2 * F, E - G) * 180 / Math.PI;
    return { rx: nrx, ry: nry, rot, flip: a * d - b * c < 0 };
  }

  /** Apply an affine matrix to path data. H/V become L; arcs are transformed exactly. Returns absolute path data. */
  function transformPath(d, m) {
    const parts = [];
    const f = PID.fmt;
    const P = (x, y) => { const p = Geom.apply(m, x, y); return `${f(p.x)} ${f(p.y)}`; };
    let cx = 0, cy = 0, sx = 0, sy = 0;
    for (const { cmd, args: a } of parsePath(d)) {
      switch (cmd) {
        case 'M': parts.push('M' + P(a[0], a[1])); cx = sx = a[0]; cy = sy = a[1]; break;
        case 'L': parts.push('L' + P(a[0], a[1])); cx = a[0]; cy = a[1]; break;
        case 'T': parts.push('T' + P(a[0], a[1])); cx = a[0]; cy = a[1]; break;
        case 'H': parts.push('L' + P(a[0], cy)); cx = a[0]; break;
        case 'V': parts.push('L' + P(cx, a[0])); cy = a[0]; break;
        case 'C': parts.push(`C${P(a[0], a[1])} ${P(a[2], a[3])} ${P(a[4], a[5])}`); cx = a[4]; cy = a[5]; break;
        case 'S': parts.push(`S${P(a[0], a[1])} ${P(a[2], a[3])}`); cx = a[2]; cy = a[3]; break;
        case 'Q': parts.push(`Q${P(a[0], a[1])} ${P(a[2], a[3])}`); cx = a[2]; cy = a[3]; break;
        case 'A': {
          const r = transformArcParams(a[0], a[1], a[2], m);
          const sweep = r.flip ? 1 - a[4] : a[4];
          parts.push(`A${f(r.rx)} ${f(r.ry)} ${f(r.rot)} ${a[3]} ${sweep} ${P(a[5], a[6])}`);
          cx = a[5]; cy = a[6];
          break;
        }
        case 'Z': parts.push('Z'); cx = sx; cy = sy; break;
      }
    }
    return parts.join(' ');
  }

  /** Sample points of an endpoint-form arc (W3C SVG implementation notes F.6.5). */
  function arcPoints(x1, y1, rx, ry, angleDeg, large, sweep, x2, y2, steps = 24) {
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (rx < EPS || ry < EPS || (Math.abs(x1 - x2) < EPS && Math.abs(y1 - y2) < EPS)) return [{ x: x1, y: y1 }, { x: x2, y: y2 }];
    const phi = angleDeg * Math.PI / 180, cs = Math.cos(phi), sn = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const x1p = cs * dx + sn * dy, y1p = -sn * dx + cs * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { const k = Math.sqrt(lam); rx *= k; ry *= k; }
    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let coef = Math.sqrt(Math.max(0, num / den));
    if (!!large === !!sweep) coef = -coef;
    const cxp = coef * (rx * y1p / ry), cyp = coef * (-ry * x1p / rx);
    const cx = cs * cxp - sn * cyp + (x1 + x2) / 2, cy = sn * cxp + cs * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => {
      const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      return a;
    };
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const pts = [];
    for (let k = 0; k <= steps; k++) {
      const t = t1 + dt * k / steps;
      const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
      pts.push({ x: cs * ex - sn * ey + cx, y: sn * ex + cs * ey + cy });
    }
    return pts;
  }

  /** Approximate bbox of path data (control-point hull for curves incl. the implicit reflected control points of
   *  S/T, sampled arcs). Covers the true bbox (arcs to within ~2 % of their radius). */
  function pathBBox(d) {
    const pts = [];
    let cx = 0, cy = 0, sx = 0, sy = 0;
    let qx = 0, qy = 0, prev = ''; // last control point (for S/T reflection) and previous command
    const reflect = kinds => (kinds.indexOf(prev) >= 0 ? [2 * cx - qx, 2 * cy - qy] : [cx, cy]);
    for (const { cmd, args: a } of parsePath(d)) {
      switch (cmd) {
        case 'M': cx = sx = a[0]; cy = sy = a[1]; pts.push([cx, cy]); break;
        case 'L': cx = a[0]; cy = a[1]; pts.push([cx, cy]); break;
        case 'T': { const r = reflect(['Q', 'T']); pts.push(r, [a[0], a[1]]); qx = r[0]; qy = r[1]; cx = a[0]; cy = a[1]; break; }
        case 'H': cx = a[0]; pts.push([cx, cy]); break;
        case 'V': cy = a[0]; pts.push([cx, cy]); break;
        case 'C': pts.push([a[0], a[1]], [a[2], a[3]], [a[4], a[5]]); qx = a[2]; qy = a[3]; cx = a[4]; cy = a[5]; break;
        case 'S': pts.push(reflect(['C', 'S']), [a[0], a[1]], [a[2], a[3]]); qx = a[0]; qy = a[1]; cx = a[2]; cy = a[3]; break;
        case 'Q': pts.push([a[0], a[1]], [a[2], a[3]]); qx = a[0]; qy = a[1]; cx = a[2]; cy = a[3]; break;
        case 'A':
          for (const p of arcPoints(cx, cy, a[0], a[1], a[2], a[3], a[4], a[5], a[6], 16)) pts.push([p.x, p.y]);
          cx = a[5]; cy = a[6];
          break;
        case 'Z': cx = sx; cy = sy; break;
      }
      prev = cmd;
    }
    return Geom.bboxOfPoints(pts) || { x: 0, y: 0, w: 0, h: 0 };
  }

  /* ================================================================================================================
   * 2.3 Symbols
   * ============================================================================================================== */

  const STROKE = 1.5;
  const DASHES = { dashed: '6 3', dotted: '1.5 2.5', dashdot: '8 3 2 3', solid: '', '': '' };
  const PRIM_TYPES = ['line', 'rect', 'circle', 'ellipse', 'polyline', 'polygon', 'path', 'arc', 'text', 'image'];
  const DIRS = ['N', 'E', 'S', 'W', 'any'];
  const PAPER = '#ffffff';
  const FONT = 'Arial, Helvetica, sans-serif';

  const LOC_OPTIONS = [
    ['field', 'Field mounted'], ['panel', 'Main control panel'], ['panelBehind', 'Behind main panel'],
    ['local', 'Local / auxiliary panel'], ['localBehind', 'Behind local panel'], ['dcs', 'DCS shared display'],
    ['dcsBehind', 'DCS – not operator accessible'], ['computer', 'Computer function'], ['plc', 'PLC'],
  ];
  const EQUIPMENT_FIELDS = [
    { key: 'service', label: 'Service', type: 'text', default: '' },
    { key: 'data', label: 'Data', type: 'textarea', default: '' },
    { key: 'designPressure', label: 'Design pressure', type: 'text', default: '' },
    { key: 'designTemp', label: 'Design temp.', type: 'text', default: '' },
    { key: 'material', label: 'Material of construction (MOC)', type: 'text', default: '' },
    { key: 'lining', label: 'Lining / coating', type: 'text', default: '' },
    { key: 'eqType', label: 'Type (e.g. JACKETED, LIMPET, S&T)', type: 'text', default: '' },
  ];
  /** Capacity (litres) for equipment that holds a volume: reactors, filters, vessels and tanks. */
  const CAPACITY_FIELD = { key: 'capacity', label: 'Capacity', type: 'number', unit: 'L', default: '' };
  function hasCapacity(def) {
    if (!def || !def.equipment) return false;
    const id = String(def.id || '');
    return def.category === 'Vessels & Tanks' || /^(reactor|filter)\./.test(id) ||
      /^(mixer\.tank|separator\.gasliquid|separator\.threephase)$/.test(id) || !!def.capacity;
  }
  const INSTRUMENT_FIELDS = [
    { key: 'fn', label: 'Function letters', type: 'text', default: '' },
    { key: 'loop', label: 'Loop no.', type: 'text', default: '' },
    { key: 'loc', label: 'Location', type: 'select', options: LOC_OPTIONS, default: 'field' },
  ];
  const INLINE_FIELDS = [{ key: 'size', label: 'Size', type: 'text', default: '' }];

  const registry = new Map();
  const missingCache = new Map();
  const thumbCache = new Map();

  /** Return a completed copy of a definition (defaults filled, standard fields appended). Does not register. */
  function normalizeDef(input) {
    const def = PID.clone(input) || {};
    def.id = String(def.id || '');
    def.name = def.name || def.id;
    def.category = def.category || (def.custom ? 'My Components' : 'Other');
    def.keywords = Array.isArray(def.keywords) ? def.keywords : (def.keywords ? String(def.keywords).split(/[,\s]+/).filter(Boolean) : []);
    def.w = +def.w > 0 ? +def.w : 40;
    def.h = +def.h > 0 ? +def.h : 40;
    def.ports = Array.isArray(def.ports) ? def.ports : [];
    def.shapes = Array.isArray(def.shapes) ? def.shapes : [];
    def.fields = Array.isArray(def.fields) ? def.fields : [];
    def.defaults = def.defaults && typeof def.defaults === 'object' ? def.defaults : {};
    if (def.tagPrefix === undefined || def.tagPrefix === null) def.tagPrefix = '';
    if (def.showTag === undefined) def.showTag = !!def.tagPrefix;
    def.labelPos = def.labelPos || 'bottom';
    def.legend = def.legend || def.name;
    const have = new Set(def.fields.map(f => f && f.key));
    const append = list => list.forEach(f => { if (!have.has(f.key)) { def.fields.push(PID.clone(f)); have.add(f.key); } });
    if (def.equipment) append(EQUIPMENT_FIELDS);
    if (hasCapacity(def)) append([CAPACITY_FIELD]);
    if (def.instrument) append(INSTRUMENT_FIELDS);
    if (def.inline) append(INLINE_FIELDS);
    for (const p of def.ports) {
      if (p && !p.dir) p.dir = 'any';
      if (p && !p.kind) p.kind = 'process';
    }
    return def;
  }

  function validate(def) {
    const problems = [];
    if (!def || typeof def !== 'object') return ['definition is not an object'];
    if (!def.id || typeof def.id !== 'string') problems.push('missing id');
    if (!(+def.w > 0) || !(+def.h > 0)) problems.push('w/h must be positive numbers');
    if (def.shapes !== undefined && !Array.isArray(def.shapes)) problems.push('shapes must be an array');
    (Array.isArray(def.shapes) ? def.shapes : []).forEach((s, i) => {
      if (!s || PRIM_TYPES.indexOf(s.t) < 0) problems.push(`shape ${i}: unknown primitive type "${s && s.t}"`);
    });
    const ids = new Set();
    const w = +def.w || 0, h = +def.h || 0;
    (Array.isArray(def.ports) ? def.ports : []).forEach((p, i) => {
      if (!p || !p.id) { problems.push(`port ${i}: missing id`); return; }
      if (ids.has(p.id)) problems.push(`port "${p.id}": duplicate id`);
      ids.add(p.id);
      if (!isFinite(p.x) || !isFinite(p.y)) problems.push(`port "${p.id}": x/y must be numbers`);
      if (p.dir && DIRS.indexOf(p.dir) < 0) problems.push(`port "${p.id}": bad dir "${p.dir}"`);
      const ox = p.x - w / 2, oy = p.y - h / 2;
      if (Math.abs(ox / 10 - Math.round(ox / 10)) > 1e-6 || Math.abs(oy / 10 - Math.round(oy / 10)) > 1e-6) {
        problems.push(`port "${p.id}": offset from box centre (${PID.fmt(ox)}, ${PID.fmt(oy)}) is not a multiple of 10`);
      }
    });
    if (def.inline) {
      const ps = def.ports || [];
      if (ps.length < 2) problems.push('inline symbol needs 2 ports');
      else if (Math.abs(ps[0].y - ps[1].y) > 1e-6) problems.push('inline symbol ports[0] and ports[1] must share the same y');
    }
    return problems;
  }

  /* ---------------------------------------------------------------------------------------------------------------
   * Item nozzles (item.nozzles): flanges and NB sizes on equipment connections, like on a P&ID.
   *   {id, port, size, flange}        flange / size on one of the symbol's own nozzles (port = its port id)
   *   {id, x, y, dir, size, flange}   an extra nozzle: x, y on the shell outline (local symbol units), pointing dir;
   *                                    it is a port (id = nozzle id) that lines connect to like any other
   * Either kind can carry a header (manifold): header: {height, spacing, side, branches: [{id, size, flange}], end}. The nozzle then
   * ends in a cross pipe with one flanged connection per branch; lines connect to the branches (port id = branch id)
   * and no longer to the nozzle itself.
   * ------------------------------------------------------------------------------------------------------------- */
  const NZ_LEN = 14;   // extra nozzle stub length
  const NZ_DIRS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  function itemNozzles(item) {
    return item && Array.isArray(item.nozzles) ? item.nozzles.filter(n => n && typeof n === 'object' && n.id) : [];
  }
  /** {sx, sy: shell end, px, py: port end, dx, dy: outward unit vector, builtin} of a nozzle, or null. */
  function nozzleGeom(n, def) {
    if (n.port) {
      const p = (def.ports || []).find(q => q.id === n.port);
      if (!p) return null;
      const v = NZ_DIRS[p.dir] || [0, -1];
      return { sx: +p.x - v[0] * NZ_LEN, sy: +p.y - v[1] * NZ_LEN, px: +p.x, py: +p.y, dx: v[0], dy: v[1], dir: p.dir, builtin: true };
    }
    const v = NZ_DIRS[n.dir] || [0, -1];
    const x = +n.x || 0, y = +n.y || 0, len = +n.len > 0 ? +n.len : NZ_LEN;   // len: set by "Arrange nozzles" (one row)
    return { sx: x, sy: y, px: x + v[0] * len, py: y + v[1] * len, dx: v[0], dy: v[1], dir: n.dir in NZ_DIRS ? n.dir : 'N', builtin: false };
  }
  const HDR_BRANCH = 14;   // branch stub length on a header
  const hasHeader = n => !!(n && n.header && Array.isArray(n.header.branches) && n.header.branches.length);
  /** Header of a nozzle in local units: {g (nozzle), cx, cy (where the riser meets the cross pipe), ux, uy (along it),
   *  a, z (its two ends along u), side, branches: [{b, sx, sy, px, py, dx, dy, dir}], end}, or null. Branches run left to
   *  right (top to bottom on side nozzles). header.side: 'center' (default), or 'left' / 'right' - the line rises from
   *  the nozzle, turns and runs to that side, as drawn on plant P&IDs. header.end: connection at the far end of it. */
  function headerGeom(n, def) {
    const g = hasHeader(n) && nozzleGeom(n, def);
    if (!g) return null;
    const h = n.header, k = h.branches.length, height = +h.height > 0 ? +h.height : 10, sp = +h.spacing > 0 ? +h.spacing : 20;
    const side = h.side === 'left' || h.side === 'right' ? h.side : 'center', sg = side === 'left' ? -1 : 1;
    const ux = Math.abs(g.dy), uy = Math.abs(g.dx);
    const cx = g.px + g.dx * height, cy = g.py + g.dy * height;
    const at = i => (side === 'center' ? (i - (k - 1) / 2) * sp : side === 'left' ? (i - k) * sp : (i + 1) * sp);
    const far = side === 'center' ? (k - 1) * sp / 2 + 5 : sg * (k * sp + 8);
    const branches = h.branches.map((b, i) => {
      const t = at(i), sx = cx + ux * t, sy = cy + uy * t;
      return { b, sx, sy, px: sx + g.dx * HDR_BRANCH, py: sy + g.dy * HDR_BRANCH, dx: g.dx, dy: g.dy, dir: g.dir };
    });
    let end = null;
    if (h.end) {
      const sx = cx + ux * far, sy = cy + uy * far;
      end = { b: h.end, sx, sy, px: sx + ux * sg * 8, py: sy + uy * sg * 8, dx: ux * sg, dy: uy * sg, dir: ux ? (sg < 0 ? 'W' : 'E') : (sg < 0 ? 'N' : 'S') };
    }
    return { g, cx, cy, ux, uy, side, a: side === 'center' ? -far : 0, z: far, height, branches, end };
  }
  /** All connections of a header: its branches, then the one at the end of the line. */
  const headerConns = n => (hasHeader(n) ? n.header.branches.concat(n.header.end ? [n.header.end] : []) : []);
  /** Size text of an equipment connection (built-in port, added nozzle or header branch); '' when none is given. */
  function nozzleSize(item, portId) {
    for (const n of itemNozzles(item)) {
      if ((n.port || n.id) === portId) return String(n.size || '').trim();
      const b = headerConns(n).find(q => q.id === portId);
      if (b) return String(b.size || '').trim();
    }
    return '';
  }

  /** Ports added by an item's extra nozzles (local symbol units). */
  function nozzlePorts(item, def) {
    const out = [];
    for (const n of itemNozzles(item)) {
      const H = headerGeom(n, def);
      if (H) {
        H.branches.forEach((q, i) => out.push({ id: String(q.b.id), x: q.px, y: q.py, dir: H.g.dir, kind: 'process', header: { base: n.port || n.id, i, n: H.branches.length, side: H.side } }));
        if (H.end) out.push({ id: String(H.end.b.id), x: H.end.px, y: H.end.py, dir: H.end.dir, kind: 'process', header: { base: n.port || n.id, end: true, n: H.branches.length, side: H.side } });
        if (!n.port) out.push({ id: String(n.id), x: H.g.px, y: H.g.py, dir: H.g.dir, kind: 'process' });
        continue;
      }
      if (n.port) continue;
      const g = nozzleGeom(n, def);
      if (g) out.push({ id: String(n.id), x: g.px, y: g.py, dir: g.dir, kind: 'process' });
    }
    return out;
  }
  /** Drawing primitives of an item's nozzles: stub, flange pair, size text. */
  function nozzleShapes(item, def) {
    const out = [];
    for (const n of itemNozzles(item)) {
      const g = nozzleGeom(n, def);
      if (!g) continue;
      const r = v => Math.round(v * 100) / 100;
      const H = headerGeom(n, def);
      if (H) {
        const ln = (x1, y1, x2, y2, sw) => out.push(Object.assign({ t: 'line', x1: r(x1), y1: r(y1), x2: r(x2), y2: r(y2) }, sw ? { sw } : {}));
        ln(g.px, g.py, H.cx, H.cy);
        ln(H.cx + H.ux * H.a, H.cy + H.uy * H.a, H.cx + H.ux * H.z, H.cy + H.uy * H.z, H.side === 'center' ? 2.6 : 0);
        if (H.side !== 'center' && H.height >= 14) {
          // flow into the nozzle
          const bx = g.px + g.dx * 9, by = g.py + g.dy * 9;
          out.push({ t: 'polyline', pts: [[g.px + g.dx, g.py + g.dy], [bx + H.ux * 3.2, by + H.uy * 3.2], [bx - H.ux * 3.2, by - H.uy * 3.2], [g.px + g.dx, g.py + g.dy]].map(q => q.map(r)), fill: 'currentColor' });
        }
        for (const q of H.branches.concat(H.end ? [H.end] : [])) {
          ln(q.sx, q.sy, q.px, q.py);
          if (q.b.flange !== false) for (const k of [5, 2.6]) {
            const cx = q.px - q.dx * k, cy = q.py - q.dy * k, vx = Math.abs(q.dy) * 3.6, vy = Math.abs(q.dx) * 3.6;
            ln(cx - vx, cy - vy, cx + vx, cy + vy, 1.1);
          }
        }
      }
      if (!g.builtin) out.push({ t: 'line', x1: r(g.sx), y1: r(g.sy), x2: r(g.px), y2: r(g.py) });
      if (n.flange !== false) {
        // two flange faces across the stub, close to the port end
        for (const k of [5, 2.6]) {
          const cx = g.px - g.dx * k, cy = g.py - g.dy * k;
          out.push({ t: 'line', x1: r(cx - g.dy * 3.6), y1: r(cy - g.dx * 3.6), x2: r(cx + g.dy * 3.6), y2: r(cy + g.dx * 3.6), sw: 1.1 });
        }
      }
    }
    return out;
  }
  /** Size labels of an item's nozzles: [{x, y (local port end), dir, text}]. Drawn upright in world space by
   *  js/render.js (vertical beside top / bottom nozzles, horizontal above side nozzles, as on a P&ID sheet). */
  function nozzleLabels(item, def) {
    if (!item || item.showNozzleSizes === false) return [];
    const out = [];
    for (const n of itemNozzles(item)) {
      const size = String(n.size || '').trim();
      const H = headerGeom(n, def);
      if (H) {
        for (const q of H.branches) if (String(q.b.size || '').trim()) out.push({ x: q.sx, y: q.sy, dir: H.g.dir, text: String(q.b.size).trim(), off: 2.5 }); // along the stub, below the valve
        if (H.end && String(H.end.b.size || '').trim()) out.push({ x: H.end.px, y: H.end.py, dir: H.end.dir, text: String(H.end.b.size).trim(), below: true });
        // size of the header itself: past the end of a centred cross pipe, beside the nozzle of a one-sided one
        if (size && H.side !== 'center') out.push({ x: H.g.px, y: H.g.py, dir: H.g.dir, text: size, off: 2.5 });
        else if (size) out.push({ x: H.cx + H.ux * H.z, y: H.cy + H.uy * H.z, dir: H.ux ? 'E' : 'S', text: size });
        continue;
      }
      const g = size && nozzleGeom(n, def);
      if (g) out.push({ x: g.px, y: g.py, dir: g.dir, text: size });
    }
    return out;
  }

  function mergedProps(def, props) {
    const out = {};
    for (const f of (def && def.fields) || []) if (f && f.key && f.default !== undefined) out[f.key] = f.default;
    Object.assign(out, (def && def.defaults) || {}, props || {});
    return out;
  }

  function isTruthy(v) {
    return !(v === undefined || v === null || v === false || v === '' || v === 0 || v === 'false' || v === '0');
  }

  /** Evaluate a `when` condition: 'key' | '!key' | 'key=value' | 'key!=value' | 'key=a|b'; '&&' joins conditions. */
  function evalWhen(when, props) {
    if (when === undefined || when === null || when === '') return true;
    if (typeof when === 'function') { try { return !!when(props || {}); } catch (e) { return false; } }
    props = props || {};
    return String(when).split('&&').every(part => {
      const c = part.trim();
      if (!c) return true;
      let m = /^([^!=]+?)\s*(!=|=)\s*(.*)$/.exec(c);
      if (m) {
        const v = props[m[1].trim()];
        const sv = v === undefined || v === null ? '' : String(v);
        const hit = m[3].split('|').map(s => s.trim()).indexOf(sv) >= 0;
        return m[2] === '=' ? hit : !hit;
      }
      if (c[0] === '!') return !isTruthy(props[c.slice(1).trim()]);
      return isTruthy(props[c]);
    });
  }

  function dashArray(dash, div) {
    if (!dash) return null;
    const raw = DASHES[dash] !== undefined ? DASHES[dash] : String(dash);
    if (!raw) return null;
    if (!div || div === 1) return raw;
    return raw.split(/[\s,]+/).filter(Boolean).map(v => PID.fmt(parseFloat(v) / div)).join(' ');
  }

  /** Arc primitive -> path data. Angles in degrees, 0 = +x, positive = clockwise on screen. The arc runs from a0 to a1:
   *  a1 > a0 sweeps clockwise, a1 < a0 counter-clockwise; |a1 - a0| >= 360 draws a full circle. */
  function arcPathD(cx, cy, r, a0, a1) {
    const d = a1 - a0;
    if (!(r > 0) || Math.abs(d) < 1e-9) return '';
    const pt = a => { const t = a * Math.PI / 180; return `${PID.fmt(cx + r * Math.cos(t))} ${PID.fmt(cy + r * Math.sin(t))}`; };
    const R = PID.fmt(r);
    if (Math.abs(d) >= 360 - 1e-9) {
      // full circle as two half arcs
      return `M${pt(a0)} A${R} ${R} 0 1 1 ${pt(a0 + 180)} A${R} ${R} 0 1 1 ${pt(a0)}`;
    }
    return `M${pt(a0)} A${R} ${R} 0 ${Math.abs(d) > 180 ? 1 : 0} ${d > 0 ? 1 : 0} ${pt(a1)}`;
  }

  function textOf(p, ctx, props) {
    let v;
    const bind = p.bind;
    if (!bind) v = p.text;
    else if (bind === 'tag') v = ctx.tag !== undefined && ctx.tag !== null ? ctx.tag : (ctx.item ? ctx.item.tag : '');
    else if (bind === 'fn' || bind === 'loop') v = props[bind];
    else if (bind.indexOf('prop:') === 0) v = props[bind.slice(5)];
    else v = props[bind];
    return String(v === undefined || v === null ? '' : v);
  }

  /** Render the primitives of `def` into `parentG` (already transformed by itemMatrix). Returns the created
   *  elements aligned with def.shapes (null for skipped primitives).
   *  ctx = { props, tag, item?, scale?, swScale?, thumb? } */
  function renderInto(parentG, def, ctx = {}) {
    const item = ctx.item || null;
    const props = mergedProps(def, ctx.props !== undefined ? ctx.props : (item ? item.props : null));
    const itemScale = Math.abs(+(item ? item.scale : ctx.scale) || 1);
    const swScale = ctx.swScale || 1;
    const rot = item ? (+item.rot || 0) : 0;
    const fx = item && item.flipX ? -1 : 1, fy = item && item.flipY ? -1 : 1;
    const needUpright = !!item && (((rot % 360) + 360) % 360 !== 0 || fx < 0 || fy < 0);
    const [rc, rs] = cosSinDeg(rot);
    const mirroredX = fx * rc < -0.01; // local +x points to world -x -> swap start/end anchors of upright text
    const verticalX = Math.abs(rs) > 0.7071; // local x axis runs (near) vertically -> centre start/end anchored text
    const out = [];
    const S = PID.svg;

    const nzShapes = item && item.nozzles ? nozzleShapes(item, def) : [];
    (nzShapes.length ? (def.shapes || []).concat(nzShapes) : (def.shapes || [])).forEach((p, idx) => {
      if (!p || (p.when !== undefined && !evalWhen(p.when, props))) { out.push(null); return; }
      let el = null;
      const n = v => +v || 0;
      switch (p.t) {
        case 'line': el = S('line', { x1: n(p.x1), y1: n(p.y1), x2: n(p.x2), y2: n(p.y2) }); break;
        case 'rect': {
          const x = Math.min(n(p.x), n(p.x) + n(p.w)), y = Math.min(n(p.y), n(p.y) + n(p.h));
          el = S('rect', { x, y, width: Math.abs(n(p.w)), height: Math.abs(n(p.h)), rx: p.rx ? n(p.rx) : null, ry: p.ry ? n(p.ry) : null });
          break;
        }
        case 'circle': el = S('circle', { cx: n(p.cx), cy: n(p.cy), r: Math.abs(n(p.r)) }); break;
        case 'ellipse': el = S('ellipse', { cx: n(p.cx), cy: n(p.cy), rx: Math.abs(n(p.rx)), ry: Math.abs(n(p.ry)) }); break;
        case 'polyline': case 'polygon':
          el = S(p.t, { points: (p.pts || []).map(q => `${PID.fmt(n(q[0]))},${PID.fmt(n(q[1]))}`).join(' ') });
          break;
        case 'path': el = S('path', { d: p.d || '' }); break;
        case 'arc': {
          const d = arcPathD(n(p.cx), n(p.cy), Math.abs(n(p.r)), n(p.a0), n(p.a1));
          if (d) el = S('path', { d });
          break;
        }
        case 'image':
          if (p.href) {
            el = S('image', { x: n(p.x), y: n(p.y), width: n(p.w), height: n(p.h), href: p.href, preserveAspectRatio: p.preserve || 'none' });
            el.setAttributeNS(PID.xlinkNS, 'xlink:href', p.href);
          }
          break;
        case 'text': el = buildText(p); break;
        default: break;
      }
      if (!el) { out.push(null); return; }
      if (p.t !== 'text' && p.t !== 'image') applyStroke(el, p);
      if (p.opacity !== undefined && p.opacity !== null && p.opacity !== '') el.setAttribute('opacity', PID.fmt(+p.opacity));
      if (ctx.indexAttr) el.setAttribute('data-index', String(idx));
      parentG.appendChild(el);
      out.push(el);
    });
    return out;

    function paint(v, def0) {
      if (v === undefined || v === null || v === '') return def0;
      if (v === 'paper') return ctx.thumb ? null : PAPER;
      return v;
    }
    function applyStroke(el, p) {
      const fill = paint(p.fill, 'none');
      if (fill === null) el.setAttribute('style', 'fill:var(--sym-paper,#fff)');
      else el.setAttribute('fill', fill);
      const stroke = paint(p.stroke, 'currentColor');
      if (stroke === null) el.setAttribute('stroke', 'var(--sym-paper,#fff)');
      else el.setAttribute('stroke', stroke);
      if (stroke !== 'none') {
        const sw = (p.sw !== undefined && p.sw !== null && p.sw !== '' ? +p.sw : STROKE) * swScale / itemScale;
        el.setAttribute('stroke-width', PID.fmt(sw, 4));
        el.setAttribute('stroke-linecap', p.cap || 'round');
        el.setAttribute('stroke-linejoin', p.join || 'round');
        const da = dashArray(p.dash, itemScale / swScale);
        if (da) el.setAttribute('stroke-dasharray', da);
      }
    }
    function buildText(p) {
      const str = textOf(p, ctx, props);
      if (!str) return null;
      let x = +p.x || 0, y = +p.y || 0;
      let size = +p.size || 10;
      // optional `fit`: maximum text width in local units — long (bound) text is shrunk to fit, down to 55 %
      if (+p.fit > 0 && typeof PID.textWidth === 'function') {
        const wMax = Math.max(...str.split('\n').map(l => PID.textWidth(l, size, !!p.bold)));
        if (wMax > +p.fit) size = Math.max(size * 0.55, size * (+p.fit / wMax));
      }
      let anchor = p.anchor || 'middle';
      const upright = p.upright !== false && needUpright;
      // Text angle in the world: 0 = horizontal. Symbols with `axisText` (connectors, flags) keep their text along
      // the symbol's long axis, turned so it reads from the bottom or the right (ISO 128), with rows kept in order.
      let theta = 0;
      if (upright && def.axisText) {
        let a = ((rot + (fx < 0 ? 180 : 0)) % 360 + 360) % 360;
        theta = a < 90 ? a : a < 270 ? a - 180 : a - 360;
        const [tc, ts] = cosSinDeg(theta);
        // reading-down vs. the world direction of local +y: opposite -> mirror the row position across the box
        if ((-ts * -rs + tc * rc) * fy < 0) y = (+def.h || 0) - y;
        // reading direction vs. the world direction of local +x: opposite -> swap start/end anchors
        if ((tc * rc + ts * rs) * fx < 0 && anchor !== 'middle') anchor = anchor === 'start' ? 'end' : 'start';
      } else if (upright && anchor !== 'middle') {
        if (verticalX) anchor = 'middle';
        else if (mirroredX) anchor = anchor === 'start' ? 'end' : 'start';
      }
      const fill = paint(p.fill, 'currentColor');
      const el = S('text', {
        x, y, 'font-family': FONT, 'font-size': size, 'text-anchor': anchor, 'dominant-baseline': 'central',
        'font-weight': p.bold ? 'bold' : null, 'font-style': p.italic ? 'italic' : null,
        fill: fill === null ? null : fill, style: fill === null ? 'fill:var(--sym-paper,#fff)' : null,
      });
      const stroke = paint(p.stroke, 'none');
      if (stroke && stroke !== 'none') {
        el.setAttribute('stroke', stroke);
        el.setAttribute('stroke-width', PID.fmt(((p.sw !== undefined ? +p.sw : 0.5) * swScale) / itemScale, 4));
      }
      const lines = str.split('\n');
      if (lines.length === 1) el.textContent = str;
      else {
        const lh = size * 1.2;
        lines.forEach((ln, i) => el.appendChild(S('tspan', { x, y: y + (i - (lines.length - 1) / 2) * lh, text: ln || ' ' })));
      }
      if (upright) {
        // counter-transform about the anchor: T = translate(x,y) · scale(fx,fy) · rotate(theta - rot) · translate(-x,-y)
        const m = Geom.multiply(Geom.translate(x, y), Geom.scale(fx, fy), Geom.rotate(theta - rot), Geom.translate(-x, -y));
        el.setAttribute('transform', Geom.toSVG(m));
      }
      return el;
    }
  }

  /** Approximate bbox of the primitives of a symbol in local coordinates (null when it draws nothing). */
  function contentBBox(def, props) {
    const P = mergedProps(def, props);
    let box = null;
    const add = (b, pad = 0) => { if (b) box = Geom.unionBox(box, Geom.expandBox(b, pad)); };
    for (const p of def.shapes || []) {
      if (!p || (p.when !== undefined && !evalWhen(p.when, P))) continue;
      const pad = (p.stroke === 'none' ? 0 : (p.sw !== undefined ? +p.sw : STROKE) / 2);
      const n = v => +v || 0;
      switch (p.t) {
        case 'line': add(Geom.bboxOfPoints([[n(p.x1), n(p.y1)], [n(p.x2), n(p.y2)]]), pad); break;
        case 'rect': case 'image': add(Geom.bboxOfPoints([[n(p.x), n(p.y)], [n(p.x) + n(p.w), n(p.y) + n(p.h)]]), pad); break;
        case 'circle': add({ x: n(p.cx) - n(p.r), y: n(p.cy) - n(p.r), w: 2 * n(p.r), h: 2 * n(p.r) }, pad); break;
        case 'ellipse': add({ x: n(p.cx) - n(p.rx), y: n(p.cy) - n(p.ry), w: 2 * n(p.rx), h: 2 * n(p.ry) }, pad); break;
        case 'polyline': case 'polygon': add(Geom.bboxOfPoints(p.pts || []), pad); break;
        case 'path': if (p.d) add(pathBBox(p.d), pad); break;
        case 'arc': { const d = arcPathD(n(p.cx), n(p.cy), n(p.r), n(p.a0), n(p.a1)); if (d) add(pathBBox(d), pad); break; }
        case 'text': {
          const str = p.bind ? (p.text || 'XX') : (p.text || '');
          if (!str) break;
          const size = +p.size || 10;
          const lines = String(str).split('\n');
          const w = Math.max(...lines.map(l => PID.textWidth(l, size, p.bold)));
          const h = lines.length * size * 1.2;
          const a = p.anchor || 'middle';
          const x0 = a === 'start' ? n(p.x) : a === 'end' ? n(p.x) - w : n(p.x) - w / 2;
          add({ x: x0, y: n(p.y) - h / 2, w, h });
          break;
        }
        default: break;
      }
    }
    return box;
  }

  const Symbols = {
    hasCapacity,
    STROKE,
    PAPER,
    FONT,
    DASHES,
    LOCATIONS: LOC_OPTIONS,
    CATEGORIES: ['Valves', 'Actuated Valves', 'Relief & Regulators', 'Pumps', 'Compressors & Blowers', 'Drivers',
      'Heat Exchangers', 'Heating & Cooling', 'Vessels & Tanks', 'Columns & Reactors', 'Separators & Filters',
      'Solids Handling', 'Instruments', 'Primary Elements', 'Piping & Fittings', 'Connectors & Labels', 'My Components'],

    /** Register built-in definition(s). Completes defaults, warns about duplicates / problems. Returns def(s). */
    register(defOrArray) {
      if (Array.isArray(defOrArray)) return defOrArray.map(d => Symbols.register(d)).filter(Boolean);
      if (!defOrArray || !defOrArray.id) { console.warn('[PID.Symbols] register: definition without id ignored', defOrArray); return null; }
      const def = normalizeDef(defOrArray);
      const problems = validate(def);
      if (problems.length) console.warn(`[PID.Symbols] "${def.id}": ${problems.join('; ')}`);
      if (registry.has(def.id) && !def.custom) console.warn(`[PID.Symbols] duplicate symbol id "${def.id}" (replaced)`);
      registry.set(def.id, def);
      thumbCache.clear();
      return def;
    },
    get: id => registry.get(id),
    has: id => registry.has(id),
    all: () => Array.from(registry.values()),
    /** [{name, symbols}] in CATEGORIES order, unknown categories after (alphabetical). */
    byCategory(opts = {}) {
      const groups = new Map(Symbols.CATEGORIES.map(c => [c, []]));
      const extra = new Map();
      for (const def of registry.values()) {
        (groups.get(def.category) || (extra.get(def.category) || extra.set(def.category, []).get(def.category))).push(def);
      }
      const custom = groups.get('My Components');
      custom.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      const out = [];
      for (const [name, symbols] of groups) if (symbols.length || opts.includeEmpty) out.push({ name, symbols });
      Array.from(extra.keys()).sort().forEach(name => out.push({ name, symbols: extra.get(name) }));
      return out;
    },
    /** Register a user-made symbol (custom:true, category defaults to 'My Components'). Emits bus 'library:change'. */
    registerCustom(def, opts = {}) {
      if (!def || !def.id) { console.warn('[PID.Symbols] registerCustom: definition without id ignored'); return null; }
      const d = PID.clone(def);
      d.custom = true;
      d.category = d.category || 'My Components';
      if (!d.createdAt) d.createdAt = Date.now();
      if (!d.updatedAt) d.updatedAt = d.createdAt;
      const out = Symbols.register(d);
      if (out && !opts.silent) PID.bus.emit('library:change', { id: out.id, action: 'register' });
      return out;
    },
    removeCustom(id, opts = {}) {
      const def = registry.get(id);
      if (!def || !def.custom) return false;
      registry.delete(id);
      thumbCache.clear();
      if (!opts.silent) PID.bus.emit('library:change', { id, action: 'remove' });
      return true;
    },
    customAll: () => Array.from(registry.values()).filter(d => d.custom),

    /** The built-in definition a user-made one was copied from, or null. Copies store it as `base`; older copies are
     *  recognised by their name ("Copy of …") or, when renamed, by the keywords they inherited. */
    baseOf(def) {
      if (!def) return null;
      const builtin = id => { const b = id && registry.get(id); return b && !b.custom ? b : null; };
      if (!def.custom) return builtin(def.id);
      if (def.base) return builtin(def.base);
      const list = Array.from(registry.values()).filter(d => !d.custom && !!d.equipment === !!def.equipment && !!d.instrument === !!def.instrument);
      const name = String(def.name || '').replace(/^(\s*copy of\s+)+/i, '').trim().toLowerCase();
      const same = list.find(d => d.name.toLowerCase() === name);
      if (same) return same;
      const own = new Set((def.keywords || []).map(k => String(k).toLowerCase()));
      let best = null, score = 0;
      if (own.size >= 3) for (const d of list) {
        const kw = d.keywords || [];
        const hit = kw.filter(k => own.has(String(k).toLowerCase())).length;
        const sc = hit / Math.max(own.size, kw.length);
        if (hit >= 3 && sc > score) { best = d; score = sc; }
      }
      return score >= 0.7 ? best : null;
    },

    /** Ranked search over name, id, keywords and category. Every query word must match something. */
    search(query) {
      const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return Symbols.all();
      const scored = [];
      for (const def of registry.values()) {
        const name = String(def.name).toLowerCase(), id = def.id.toLowerCase(), cat = String(def.category).toLowerCase();
        const kws = (def.keywords || []).map(k => String(k).toLowerCase());
        const legend = String(def.legend || '').toLowerCase();
        const tag = String(def.tagPrefix || '').toLowerCase();
        let total = 0, ok = true;
        for (const w of words) {
          let s = 0;
          if (name === w) s = 120;
          else if (name.startsWith(w)) s = 100;
          else if (name.split(/[\s\-/()]+/).some(t => t.startsWith(w))) s = 80;
          else if (name.includes(w)) s = 60;
          if (kws.some(k => k === w)) s = Math.max(s, 55);
          else if (kws.some(k => k.startsWith(w))) s = Math.max(s, 45);
          else if (kws.some(k => k.includes(w))) s = Math.max(s, 30);
          if (id.includes(w)) s = Math.max(s, 35);
          if (tag && tag === w) s = Math.max(s, 40);
          if (legend.includes(w)) s = Math.max(s, 25);
          if (cat.includes(w)) s = Math.max(s, 15);
          if (!s) { ok = false; break; }
          total += s;
        }
        if (ok) scored.push({ def, total });
      }
      scored.sort((a, b) => b.total - a.total || String(a.def.name).localeCompare(String(b.def.name)));
      return scored.map(s => s.def);
    },

    renderInto,
    evalWhen,
    validate,
    normalize: normalizeDef,
    mergedProps,
    contentBBox,
    itemNozzles, nozzleGeom, nozzlePorts, nozzleShapes, nozzleLabels, NZ_LEN, hasHeader, headerGeom, headerConns, nozzleSize,
    dashArray: dash => dashArray(dash, 1),

    /** SVG string of a fitted, centred thumbnail. opts: {padding=4, props, tag, color}. */
    thumbnail(def, size = 48, opts = {}) {
      if (typeof def === 'string') def = Symbols.get(def) || Symbols.missing(def);
      if (!def) return '';
      const key = `${def.id}|${def.updatedAt || ''}|${size}|${JSON.stringify(opts || {})}`;
      const hit = thumbCache.get(key);
      if (hit) return hit;
      const padding = opts.padding !== undefined ? +opts.padding : 4;
      let box = contentBBox(def, opts.props) || { x: 0, y: 0, w: def.w, h: def.h };
      if (box.w < 1) box = { ...box, x: box.x - 0.5, w: 1 };
      if (box.h < 1) box = { ...box, y: box.y - 0.5, h: 1 };
      const inner = Math.max(4, size - 2 * padding);
      const k = inner / Math.max(box.w, box.h);
      const screenSW = PID.clamp(STROKE * k, 1.1, 1.6);
      const svgEl = document.createElementNS(PID.svgNS, 'svg');
      const side = Math.max(box.w, box.h) + 2 * padding / k;
      const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
      svgEl.setAttribute('xmlns', PID.svgNS);
      svgEl.setAttribute('class', 'sym-thumb');
      svgEl.setAttribute('width', String(size));
      svgEl.setAttribute('height', String(size));
      svgEl.setAttribute('viewBox', [cx - side / 2, cy - side / 2, side, side].map(v => PID.fmt(v)).join(' '));
      svgEl.setAttribute('aria-hidden', 'true');
      if (opts.color) svgEl.setAttribute('color', opts.color);
      const g = document.createElementNS(PID.svgNS, 'g');
      svgEl.appendChild(g);
      renderInto(g, def, {
        props: opts.props, tag: opts.tag !== undefined ? opts.tag : '', swScale: screenSW / (STROKE * k), thumb: true,
      });
      const str = new XMLSerializer().serializeToString(svgEl);
      if (thumbCache.size > 3000) thumbCache.clear();
      thumbCache.set(key, str);
      return str;
    },

    /** Ports in world coordinates: [{id, x, y, dir, kind}]. Optional `def` overrides the registry lookup. A nozzle that
     *  carries a header is left out (lines connect to the header's branches) unless opts.all; there branches also
     *  have `header: {base, i, n}`. */
    portsWorld(item, def, opts) {
      def = def || Symbols.get(item.symbol) || Symbols.missing(item.symbol);
      const m = Geom.itemMatrix(item, def);
      const extra = item && item.nozzles ? nozzlePorts(item, def) : [];
      const all = !!(opts && opts.all);
      const taken = all ? null : new Set(extra.filter(p => p.header).map(p => p.header.base));
      let list = extra.length ? (def.ports || []).concat(extra) : (def.ports || []);
      if (taken && taken.size) list = list.filter(p => !taken.has(p.id));
      return list.map(p => {
        const w = Geom.apply(m, +p.x || 0, +p.y || 0);
        const q = { id: p.id, x: Math.round(w.x * 1e6) / 1e6, y: Math.round(w.y * 1e6) / 1e6, dir: Geom.rotateDir(p.dir || 'any', item), kind: p.kind || 'process' };
        if (all && p.header) q.header = p.header;
        return q;
      });
    },
    port(item, portId, def) {
      return Symbols.portsWorld(item, def).find(p => p.id === portId) || null;
    },
    /** World bbox of the transformed symbol box (label excluded). */
    bboxWorld(item, def) {
      def = def || Symbols.get(item.symbol) || Symbols.missing(item.symbol);
      return Geom.transformBox({ x: 0, y: 0, w: def.w, h: def.h }, Geom.itemMatrix(item, def));
    },
    /** Placeholder definition for unknown symbol ids (not registered). */
    missing(id) {
      let d = missingCache.get(id);
      if (!d) {
        d = normalizeDef({
          id: String(id || 'missing'), name: `Missing symbol (${id})`, category: 'Other', w: 40, h: 40, missing: true,
          showTag: true, shapes: [
            { t: 'rect', x: 0, y: 0, w: 40, h: 40, dash: 'dashed', stroke: '#c62828', sw: 1.2 },
            { t: 'text', x: 20, y: 20, text: '?', size: 20, bold: true, fill: '#c62828' },
          ],
        });
        missingCache.set(id, d);
      }
      return d;
    },
  };
  PID.Symbols = Symbols;

  /* ================================================================================================================
   * 2.4 Line types
   * ============================================================================================================== */

  const LineTypes = {
    process: { name: 'Major Process', width: 2.5, dash: '', deco: '', decoSpacing: 0, group: 'process' },
    processMinor: { name: 'Minor Process', width: 1.5, dash: '', deco: '', decoSpacing: 0, group: 'process' },
    utility: { name: 'Utility', width: 1.5, dash: '14 3 3 3', deco: '', decoSpacing: 0, group: 'process' },
    pneumatic: { name: 'Pneumatic Signal', width: 1, dash: '', deco: 'hash2', decoSpacing: 40, group: 'signal' },
    hydraulic: { name: 'Hydraulic Signal', width: 1, dash: '', deco: 'L', decoSpacing: 40, group: 'signal' },
    electric: { name: 'Electric Signal', width: 1, dash: '7 4', deco: '', decoSpacing: 0, group: 'signal' },
    capillary: { name: 'Capillary Tube', width: 1, dash: '', deco: 'x', decoSpacing: 40, group: 'signal' },
    electromagnetic: { name: 'Electromagnetic/Sonic', width: 1, dash: '', deco: 'wave', decoSpacing: 10, group: 'signal' },
    software: { name: 'Software / Data Link', width: 1, dash: '', deco: 'circle', decoSpacing: 40, group: 'signal' },
    mechanical: { name: 'Mechanical Link', width: 1, dash: '', deco: 'dot', decoSpacing: 40, group: 'signal' },
    connection: { name: 'Instrument / Process Connection', width: 1, dash: '', deco: '', decoSpacing: 0, group: 'signal' },
    future: { name: 'Future Equipment', width: 1.5, dash: '12 6', deco: '', decoSpacing: 0, group: 'process' },
  };
  const hidden = (obj, name, value) => Object.defineProperty(obj, name, { value, enumerable: false, configurable: true, writable: true });
  hidden(LineTypes, 'order', Object.keys(LineTypes));
  /** Line type by key with fallback to 'process'. */
  hidden(LineTypes, 'get', key => LineTypes[key] || LineTypes.process);

  /** Decoration geometry along a polyline: {wave: d|null, strokes: d, fills: d, rings: [{x,y,r}]}.
   *  opts: {width, amplitude, wavelength, avoid: [{x, y, r?}]} — marks whose centre lies within r (default 11) of an
   *  avoid point (line jumps, mid arrows ...) are skipped. */
  function decorate(points, type, opts = {}) {
    const lt = typeof type === 'string' ? LineTypes.get(type) : (type || LineTypes.process);
    const out = { wave: null, strokes: '', fills: '', rings: [] };
    const pts = (points || []).map(p => [px(p), py(p)]);
    if (!lt.deco || pts.length < 2) return out;
    const f = PID.fmt;
    if (lt.deco === 'wave') {
      const amp = opts.amplitude || 3, half = (opts.wavelength || 10) / 2;
      const k = 4 / (3 * Math.PI);
      let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const L = Math.hypot(bx - ax, by - ay);
        if (L < 1e-6) continue;
        const ux = (bx - ax) / L, uy = (by - ay) / L, nx = uy, ny = -ux; // n = left-hand normal (up for +x)
        const n = Math.max(1, Math.round(L / half)), h = L / n;
        for (let j = 0; j < n; j++) {
          const s = j % 2 === 0 ? 1 : -1;
          const x0 = ax + ux * h * j, y0 = ay + uy * h * j;
          const c1x = x0 + ux * h * k + nx * amp * s * 4 / 3, c1y = y0 + uy * h * k + ny * amp * s * 4 / 3;
          const c2x = x0 + ux * h * (1 - k) + nx * amp * s * 4 / 3, c2y = y0 + uy * h * (1 - k) + ny * amp * s * 4 / 3;
          const ex = x0 + ux * h, ey = y0 + uy * h;
          d += ` C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(ex)} ${f(ey)}`;
        }
      }
      out.wave = d;
      return out;
    }
    const spacing = lt.decoSpacing || 40;
    const strokes = [], fills = [];
    const w = +opts.width || lt.width || 1;
    const avoid = Array.isArray(opts.avoid) ? opts.avoid : [];
    const blocked = (x, y) => avoid.some(a => Math.hypot(px(a) - x, py(a) - y) < (a.r || 11));
    const seg = (x1, y1, x2, y2) => strokes.push(`M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`);
    let marks = 0;
    /** One decoration mark centred at (cx, cy) on a segment with unit direction (ux, uy). */
    const mark = (cx, cy, ux, uy) => {
      const nx = uy, ny = -ux; // normal pointing "up" for a left-to-right segment
      marks++;
      switch (lt.deco) {
        case 'hash2': {
          // two parallel slashes leaning 60° from the line
          const sx = ux * 0.5 + nx * 0.866, sy = uy * 0.5 + ny * 0.866, hl = 4.5;
          for (const o of [-2.5, 2.5]) {
            const ox = cx + ux * o, oy = cy + uy * o;
            seg(ox - sx * hl, oy - sy * hl, ox + sx * hl, oy + sy * hl);
          }
          break;
        }
        case 'L': {
          const hl = 4;
          seg(cx + nx * hl, cy + ny * hl, cx - nx * hl, cy - ny * hl);
          seg(cx - nx * hl, cy - ny * hl, cx - nx * hl + ux * hl, cy - ny * hl + uy * hl);
          break;
        }
        case 'x': {
          const hl = 3.5;
          const d1x = (ux + nx) * 0.7071, d1y = (uy + ny) * 0.7071, d2x = (ux - nx) * 0.7071, d2y = (uy - ny) * 0.7071;
          seg(cx - d1x * hl, cy - d1y * hl, cx + d1x * hl, cy + d1y * hl);
          seg(cx - d2x * hl, cy - d2y * hl, cx + d2x * hl, cy + d2y * hl);
          break;
        }
        case 'circle': out.rings.push({ x: cx, y: cy, r: 2.5 }); break;
        case 'dot': {
          const r = Math.max(1.8, w * 1.6);
          fills.push(`M${f(cx - r)} ${f(cy)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0Z`);
          break;
        }
        default: marks--; break;
      }
    };
    let longest = null;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const L = Math.hypot(bx - ax, by - ay);
      if (L < 1e-6) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L;
      if (!longest || L > longest.L) longest = { ax, ay, ux, uy, L };
      if (L <= 24) continue; // keep 12 units clear of corners / ends
      const usable = L - 24;
      const n = Math.max(1, Math.round(usable / spacing));
      for (let j = 0; j < n; j++) {
        const t = 12 + usable * (j + 0.5) / n;
        const cx = ax + ux * t, cy = ay + uy * t;
        if (avoid.length && blocked(cx, cy)) continue;
        mark(cx, cy, ux, uy);
      }
    }
    // a line made only of short segments still needs one mark to be recognisable
    if (!marks && longest && longest.L >= 8) {
      const cx = longest.ax + longest.ux * longest.L / 2, cy = longest.ay + longest.uy * longest.L / 2;
      if (!(avoid.length && blocked(cx, cy))) mark(cx, cy, longest.ux, longest.uy);
    }
    out.strokes = strokes.join('');
    out.fills = fills.join('');
    return out;
  }
  hidden(LineTypes, 'decorate', decorate);

  /** SVG string previewing a line type (with dash and decorations). */
  hidden(LineTypes, 'preview', function preview(type, w = 60, h = 14) {
    const lt = LineTypes.get(type);
    const f = PID.fmt;
    const y = h / 2, pts = [[2, y], [w - 2, y]];
    const sw = Math.min(lt.width, 2.5);
    const deco = decorate(pts, lt, { width: sw });
    const color = lt.color || 'currentColor';
    let body = '';
    const dash = lt.dash ? ` stroke-dasharray="${lt.dash}"` : '';
    if (deco.wave) body += `<path d="${deco.wave}" fill="none" stroke="${color}" stroke-width="${f(sw)}"/>`;
    else body += `<path d="M2 ${f(y)}H${f(w - 2)}" fill="none" stroke="${color}" stroke-width="${f(sw)}"${dash}/>`;
    if (deco.strokes) body += `<path d="${deco.strokes}" fill="none" stroke="${color}" stroke-width="${f(sw)}" stroke-linecap="round"/>`;
    if (deco.fills) body += `<path d="${deco.fills}" fill="${color}" stroke="none"/>`;
    for (const r of deco.rings) body += `<circle cx="${f(r.x)}" cy="${f(r.y)}" r="${f(r.r)}" fill="var(--sym-paper,#fff)" stroke="${color}" stroke-width="${f(sw)}"/>`;
    return `<svg xmlns="${PID.svgNS}" class="lt-preview" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${body}</svg>`;
  });
  PID.LineTypes = LineTypes;

  /* Sheet sizes (landscape w,h in world units; portrait swaps). */
  const SheetSizes = {
    A4: [1123, 794], A3: [1587, 1123], A2: [2245, 1587], A1: [3179, 2245], A0: [4494, 3179],
    'ANSI A': [1056, 816], 'ANSI B': [1632, 1056], 'ANSI C': [2112, 1632], 'ANSI D': [3264, 2112],
  };
  /** [w, h] for a size + orientation, or null for unknown sizes (e.g. 'Custom'). */
  hidden(SheetSizes, 'dims', (size, orientation = 'landscape') => {
    const s = SheetSizes[size];
    if (!s) return null;
    return orientation === 'portrait' ? [s[1], s[0]] : [s[0], s[1]];
  });
  PID.SheetSizes = SheetSizes;

  /* ================================================================================================================
   * 2.5 Commands
   * ============================================================================================================== */

  const commands = new Map();
  const NAMED_KEYS = {
    delete: 'Delete', del: 'Delete', backspace: 'Backspace', escape: 'Escape', esc: 'Escape', enter: 'Enter',
    return: 'Enter', tab: 'Tab', space: 'Space', spacebar: 'Space', arrowup: 'ArrowUp', up: 'ArrowUp',
    arrowdown: 'ArrowDown', down: 'ArrowDown', arrowleft: 'ArrowLeft', left: 'ArrowLeft', arrowright: 'ArrowRight',
    right: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert',
    plus: '+', minus: '-',
  };
  const shortcutCache = new Map();

  function normKeyName(k) {
    if (k === ' ') return 'Space';
    const lower = k.toLowerCase();
    if (NAMED_KEYS[lower]) return NAMED_KEYS[lower];
    if (/^f\d{1,2}$/.test(lower)) return 'F' + lower.slice(1);
    if (k.length === 1) return k.toUpperCase();
    return k;
  }
  function parseShortcut(sc) {
    let p = shortcutCache.get(sc);
    if (p) return p;
    let s = String(sc).trim(), key;
    if (s === '+') { key = '+'; s = ''; }
    else if (s.endsWith('++')) { key = '+'; s = s.slice(0, -2); }
    else {
      const i = s.lastIndexOf('+');
      key = i >= 0 ? s.slice(i + 1) : s;
      s = i >= 0 ? s.slice(0, i) : '';
    }
    const mods = s ? s.split('+').map(m => m.trim().toLowerCase()) : [];
    p = {
      ctrl: mods.some(m => m === 'ctrl' || m === 'cmd' || m === 'meta' || m === 'mod' || m === 'control'),
      shift: mods.indexOf('shift') >= 0,
      alt: mods.some(m => m === 'alt' || m === 'option'),
      key: normKeyName(key),
    };
    shortcutCache.set(sc, p);
    return p;
  }
  function eventKey(ev) {
    const k = ev.key;
    if (k === undefined || k === null) return '';
    if (k === ' ' || k === 'Spacebar') return 'Space';
    if (k === 'Esc') return 'Escape';
    if (k === 'Del') return 'Delete';
    if (k === 'Up' || k === 'Down' || k === 'Left' || k === 'Right') return 'Arrow' + k;
    return k.length === 1 ? k.toUpperCase() : k;
  }
  /** Does one shortcut string match a keyboard event? */
  function shortcutMatches(sc, ev) {
    if (!sc || !ev) return false;
    const p = parseShortcut(sc);
    if (p.ctrl !== !!(ev.ctrlKey || ev.metaKey)) return false;
    if (p.alt !== !!ev.altKey) return false;
    const K = p.key;
    const isLetter = /^[A-Z]$/.test(K), isDigit = /^[0-9]$/.test(K), isNamed = K.length > 1;
    if (isLetter || isDigit || isNamed) {
      if (p.shift !== !!ev.shiftKey) return false;
    } else if (p.shift && !ev.shiftKey) {
      return false; // punctuation: Shift ignored unless the shortcut requires it ('?', '+' work either way)
    }
    const ek = eventKey(ev);
    if (isLetter) return ek === K || (!/^[A-Za-z]$/.test(ev.key || '') && ev.code === 'Key' + K);
    if (isDigit) return ek === K || ev.code === 'Digit' + K || ev.code === 'Numpad' + K;
    if (K === 'Space') return ek === 'Space' || ev.code === 'Space';
    // '+' also fires on the unshifted '=' key that carries '+' on US-style layouts (zoom in without Shift)
    if (K === '+') return ek === '+' || ev.code === 'NumpadAdd' || (ek === '=' && ev.code !== 'NumpadEqual');
    if (K === '-') return ek === '-' || ev.code === 'NumpadSubtract';
    return ek === K;
  }
  const KEY_LABELS = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Delete: 'Del', Escape: 'Esc',
    Backspace: 'Backspace', PageUp: 'PgUp', PageDown: 'PgDn',
  };

  const Commands = {
    /** register(name, {label, run(args), shortcut?, enabled?, checked?, icon?, group?}) — re-registering replaces. */
    register(name, def = {}) {
      if (!name) return null;
      const cmd = Object.assign({ label: name, group: name.split('.')[0] }, def, { name });
      if (cmd.shortcut && !Array.isArray(cmd.shortcut)) cmd.shortcut = [cmd.shortcut];
      commands.set(name, cmd);
      return cmd;
    },
    unregister(name) { return commands.delete(name); },
    get: name => commands.get(name),
    has: name => commands.has(name),
    all: () => Array.from(commands.values()),
    isEnabled(name) {
      const c = commands.get(name);
      if (!c || typeof c.run !== 'function') return false;
      try { return !c.enabled || !!c.enabled(); } catch (e) { console.error(e); return false; }
    },
    isChecked(name) {
      const c = commands.get(name);
      try { return !!(c && c.checked && c.checked()); } catch (e) { return false; }
    },
    /** Run a command; false when missing or disabled. */
    run(name, args) {
      const c = commands.get(name);
      if (!c || !Commands.isEnabled(name)) return false;
      try {
        const r = c.run(args);
        if (r && typeof r.catch === 'function') r.catch(e => console.error(`[PID.Commands] "${name}" failed:`, e));
      } catch (e) {
        console.error(`[PID.Commands] "${name}" failed:`, e);
      }
      return true;
    },
    /** Name of the command whose shortcut matches the event, or null. Preference: enabled before disabled, then an
     *  exact key match before an alias match (e.g. a command bound to '=' wins over one bound to '+' for the '=' key). */
    match(ev) {
      if (!ev || ev.isComposing) return null;
      let best = null, bestRank = Infinity;
      const ek = eventKey(ev);
      for (const c of commands.values()) {
        if (!c.shortcut) continue;
        const hits = c.shortcut.filter(sc => shortcutMatches(sc, ev));
        if (!hits.length) continue;
        const exact = hits.some(sc => parseShortcut(sc).key === ek);
        const rank = (Commands.isEnabled(c.name) ? 0 : 2) + (exact ? 0 : 1);
        if (rank < bestRank) { best = c.name; bestRank = rank; if (rank === 0) break; }
      }
      return best;
    },
    matches: shortcutMatches,
    parse: parseShortcut,
    /** Display string, e.g. 'Ctrl+Shift+Z'. Arrays use their first entry. */
    format(shortcut) {
      if (Array.isArray(shortcut)) shortcut = shortcut[0];
      if (!shortcut) return '';
      const p = parseShortcut(shortcut);
      const parts = [];
      if (p.ctrl) parts.push('Ctrl');
      if (p.alt) parts.push('Alt');
      if (p.shift) parts.push('Shift');
      parts.push(KEY_LABELS[p.key] || p.key);
      return parts.join('+');
    },
  };
  PID.Commands = Commands;

  /* ================================================================================================================
   * 2.6 UI helpers
   * ============================================================================================================== */

  const UI = {};
  PID.UI = UI;

  /** Create an HTML element. attrs: class, style (string|object), dataset, html, text, on<Event> handlers, others. */
  UI.el = function (tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class' || k === 'className') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
        else if (k === 'style') { if (typeof v === 'string') el.style.cssText = v; else setStyles(el, v); }
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'text') el.textContent = v;
        else if (k.length > 2 && k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'indeterminate') el[k] = v;
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    appendChildren(el, children);
    return el;
  };

  function rootEl(id) {
    let r = document.getElementById(id);
    if (!r) { r = document.createElement('div'); r.id = id; document.body.appendChild(r); }
    return r;
  }

  /* ---------------------------------------------- icons ------------------------------------------------------ */

  function gearPath() {
    const cx = 12, cy = 12, ri = 7.2, ro = 10, teeth = 8;
    const P = (a, r) => `${PID.fmt(cx + r * Math.cos(a * Math.PI / 180), 2)} ${PID.fmt(cy + r * Math.sin(a * Math.PI / 180), 2)}`;
    let d = '';
    for (let i = 0; i < teeth; i++) {
      const b = i * 360 / teeth;
      d += (i === 0 ? 'M' : 'L') + P(b - 13, ri) + 'L' + P(b - 8, ro) + 'L' + P(b + 8, ro) + 'L' + P(b + 13, ri);
      d += `A${ri} ${ri} 0 0 1 ${P(b + 360 / teeth - 13, ri)}`;
    }
    return `<path d="${d}Z"/><circle cx="12" cy="12" r="3"/>`;
  }
  function starPath() {
    let d = '';
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 4.2 : 9.6, a = (-90 + i * 36) * Math.PI / 180;
      d += (i ? 'L' : 'M') + PID.fmt(12 + r * Math.cos(a), 2) + ' ' + PID.fmt(12.8 + r * Math.sin(a), 2);
    }
    return `<path d="${d}Z"/>`;
  }

  const ICONS = {
    select: '<path d="M5 3.5l13 6.2-5.6 1.9-1.9 5.6z"/><path d="M12.5 12.5l6 6"/>',
    pan: '<path d="M8 12.5V5.6a1.5 1.5 0 0 1 3 0v5.4"/><path d="M11 10.6V4.5a1.5 1.5 0 0 1 3 0v6.1"/><path d="M14 10.6V6a1.5 1.5 0 0 1 3 0v5.5"/><path d="M17 9.5a1.5 1.5 0 0 1 3 0v4.6a7.4 7.4 0 0 1-7.4 7.4h-1a6.4 6.4 0 0 1-5-2.4l-3-3.9a1.6 1.6 0 0 1 2.4-2.1L8 14.4"/>',
    pipe: '<rect x="2.5" y="3" width="6" height="6" rx="1.2"/><rect x="15.5" y="15" width="6" height="6" rx="1.2"/><path d="M8.5 6h7a3 3 0 0 1 3 3v6"/>',
    text: '<path d="M5 7V4.5h14V7"/><path d="M12 4.5v15"/><path d="M9 19.5h6"/>',
    rect: '<rect x="3.5" y="5.5" width="17" height="13" rx="1.5"/>',
    ellipse: '<ellipse cx="12" cy="12" rx="9" ry="6.5"/>',
    line: '<path d="M5 19L19 5"/><circle cx="5" cy="19" r="1.2"/><circle cx="19" cy="5" r="1.2"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    'rotate-cw': '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 3.5V8.5h-5"/>',
    'rotate-ccw': '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 3.5V8.5h5"/>',
    'flip-h': '<path d="M8.5 7L3 17h5.5z"/><path d="M15.5 7L21 17h-5.5z"/><path d="M12 3v3M12 10.5v3M12 18v3"/>',
    'flip-v': '<path d="M7 8.5L17 3v5.5z"/><path d="M7 15.5L17 21v-5.5z"/><path d="M3 12h3M10.5 12h3M18 12h3"/>',
    trash: '<path d="M4 6.5h16"/><path d="M9 6.5V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5v2"/><path d="M6 6.5l.9 12.6A2 2 0 0 0 8.9 21h6.2a2 2 0 0 0 2-1.9l.9-12.6"/><path d="M10 11v5.5M14 11v5.5"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15h-.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>',
    paste: '<rect x="8" y="2.5" width="8" height="4" rx="1"/><path d="M16 4.5h1.5A2.5 2.5 0 0 1 20 7v12.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 19.5V7a2.5 2.5 0 0 1 2.5-2.5H8"/>',
    cut: '<circle cx="6" cy="6.5" r="2.8"/><circle cx="6" cy="17.5" r="2.8"/><path d="M8.3 8.2L20 19"/><path d="M8.3 15.8L20 5"/>',
    duplicate: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16V5a1 1 0 0 1 1-1h11"/><path d="M14.5 11.5v6M11.5 14.5h6"/>',
    'zoom-in': '<circle cx="10.5" cy="10.5" r="7"/><path d="M20.5 20.5l-5-5"/><path d="M10.5 7.5v6M7.5 10.5h6"/>',
    'zoom-out': '<circle cx="10.5" cy="10.5" r="7"/><path d="M20.5 20.5l-5-5"/><path d="M7.5 10.5h6"/>',
    fit: '<path d="M3.5 8.5V5A1.5 1.5 0 0 1 5 3.5h3.5"/><path d="M15.5 3.5H19A1.5 1.5 0 0 1 20.5 5v3.5"/><path d="M20.5 15.5V19a1.5 1.5 0 0 1-1.5 1.5h-3.5"/><path d="M8.5 20.5H5A1.5 1.5 0 0 1 3.5 19v-3.5"/><rect x="8.5" y="8.5" width="7" height="7" rx="1"/>',
    grid: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 9.2h17M3.5 14.8h17M9.2 3.5v17M14.8 3.5v17"/>',
    magnet: '<path d="M5 4h4.5v7.5a2.5 2.5 0 0 0 5 0V4H19v7.5a7 7 0 0 1-14 0z"/><path d="M5 8h4.5M14.5 8H19"/>',
    save: '<path d="M5 3.5h11l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5z"/><path d="M7.5 3.5V8h7.5V3.5"/><path d="M7 20.5v-6.5h10v6.5"/>',
    folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
    'folder-open': '<path d="M4.5 20l2.6-7.9A1.5 1.5 0 0 1 8.5 11H21l-2.7 8a1.5 1.5 0 0 1-1.4 1H4.5A1.5 1.5 0 0 1 3 18.5v-12A1.5 1.5 0 0 1 4.5 5H9l2 2.5h6.5A1.5 1.5 0 0 1 19 9v2"/>',
    'file-plus': '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/><path d="M12 11.5v6M9 14.5h6"/>',
    file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/>',
    'file-text': '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/><path d="M8.5 12.5h7M8.5 16h7"/>',
    download: '<path d="M12 3.5v11.5"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M4 16.5v2.5A1.5 1.5 0 0 0 5.5 20.5h13a1.5 1.5 0 0 0 1.5-1.5v-2.5"/>',
    upload: '<path d="M12 15V3.5"/><path d="M7.5 8L12 3.5 16.5 8"/><path d="M4 16.5v2.5A1.5 1.5 0 0 0 5.5 20.5h13a1.5 1.5 0 0 0 1.5-1.5v-2.5"/>',
    image: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><circle cx="9" cy="9" r="1.8"/><path d="M20.5 15l-5-5L4.5 20.5"/>',
    printer: '<path d="M6.5 9V3.5h11V9"/><path d="M6.5 17.5h-2A1.5 1.5 0 0 1 3 16v-5.5A1.5 1.5 0 0 1 4.5 9h15a1.5 1.5 0 0 1 1.5 1.5V16a1.5 1.5 0 0 1-1.5 1.5h-2"/><rect x="6.5" y="14" width="11" height="6.5" rx="1"/>',
    history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/><path d="M12 7.5V12l3.5 2"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    layers: '<path d="M12 3l9 4.8-9 4.8-9-4.8z"/><path d="M3 12.2l9 4.8 9-4.8"/><path d="M3 16.4l9 4.8 9-4.8"/>',
    settings: gearPath(),
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    edit: '<path d="M12 20.5h8.5"/><path d="M16.2 3.8a2.1 2.1 0 0 1 3 3L7.5 18.5l-4 1 1-4z"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    check: '<path d="M20 6.5L9.5 17 4 11.5"/>',
    'chevron-down': '<path d="M6 9l6 6 6-6"/>',
    'chevron-up': '<path d="M6 15l6-6 6 6"/>',
    'chevron-right': '<path d="M9 6l6 6-6 6"/>',
    'chevron-left': '<path d="M15 6l-6 6 6 6"/>',
    search: '<circle cx="10.5" cy="10.5" r="7"/><path d="M20.5 20.5l-5-5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    moon: '<path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.8 6.8 0 0 0 10.7 10.7z"/>',
    help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.3-2.4 3.8"/><path d="M12 17.2h.01"/>',
    'pen-tool': '<path d="M12 21.5l-6-9 2.2-6.5h7.6l2.2 6.5z"/><path d="M12 21.5v-8"/><circle cx="12" cy="12" r="1.6"/><path d="M8.5 3h7"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    unlock: '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.7-1.5"/>',
    'align-left': '<path d="M4 3.5v17"/><rect x="7.5" y="6" width="12.5" height="4" rx="1"/><rect x="7.5" y="14" width="7.5" height="4" rx="1"/>',
    'align-center': '<path d="M12 3v3M12 10v4M12 18v3"/><rect x="5" y="6" width="14" height="4" rx="1"/><rect x="8" y="14" width="8" height="4" rx="1"/>',
    'align-right': '<path d="M20 3.5v17"/><rect x="4" y="6" width="12.5" height="4" rx="1"/><rect x="9" y="14" width="7.5" height="4" rx="1"/>',
    'align-top': '<path d="M3.5 4h17"/><rect x="6" y="7.5" width="4" height="12.5" rx="1"/><rect x="14" y="7.5" width="4" height="7.5" rx="1"/>',
    'align-middle': '<path d="M3 12h3M10 12h4M18 12h3"/><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="8" width="4" height="8" rx="1"/>',
    'align-bottom': '<path d="M3.5 20h17"/><rect x="6" y="4" width="4" height="12.5" rx="1"/><rect x="14" y="9" width="4" height="7.5" rx="1"/>',
    'distribute-h': '<path d="M4 3.5v17M20 3.5v17"/><rect x="9" y="7" width="6" height="10" rx="1"/>',
    'distribute-v': '<path d="M3.5 4h17M3.5 20h17"/><rect x="7" y="9" width="10" height="6" rx="1"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    'eye-off': '<path d="M3.5 3.5l17 17"/><path d="M10.4 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.6 3.3"/><path d="M6.6 6.7C4 8.4 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.9-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    tag: '<path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7.4l9 9-8.9 8.9-9-9z"/><circle cx="7.8" cy="7.8" r="1.4"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
    table: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M3.5 9.5h17M3.5 14.8h17M9.5 9.5V20"/>',
    note: '<path d="M14.5 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5h14A1.5 1.5 0 0 1 20.5 5v9.5z"/><path d="M14.5 20.5v-4.5a1.5 1.5 0 0 1 1.5-1.5h4.5"/><path d="M7.5 8h9M7.5 11.5h5.5"/>',
    component: '<path d="M12 2.8l4.6 7.7H7.4z"/><rect x="3.5" y="13.5" width="7.5" height="7.5" rx="1.2"/><circle cx="16.8" cy="17.2" r="3.8"/>',
    star: starPath(),
    more: '<circle cx="5.5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18.5" cy="12" r="1"/>',
    'more-vertical': '<circle cx="12" cy="5.5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="18.5" r="1"/>',
    menu: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>',
    'sidebar-left': '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M9.5 4v16"/>',
    'sidebar-right': '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M14.5 4v16"/>',
    'git-branch': '<circle cx="6.5" cy="5.5" r="2.3"/><circle cx="6.5" cy="18.5" r="2.3"/><circle cx="17.5" cy="6.5" r="2.3"/><path d="M6.5 7.8v8.4"/><path d="M17.5 8.8c0 5.2-4 8.3-8.7 9.4"/>',
    restore: '<rect x="3" y="3.5" width="18" height="4.5" rx="1"/><path d="M4.8 8v10.5A2 2 0 0 0 6.8 20.5h10.4a2 2 0 0 0 2-2V8"/><path d="M12 17.5v-6"/><path d="M9.2 14L12 11.2 14.8 14"/>',
    compare: '<path d="M4 8h13.5"/><path d="M14 4.5L17.5 8 14 11.5"/><path d="M20 16H6.5"/><path d="M10 12.5L6.5 16 10 19.5"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><path d="M12 7.6h.01"/>',
    alert: '<path d="M10.3 4.1L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.1a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/>',
    'check-circle': '<circle cx="12" cy="12" r="8.5"/><path d="M8.3 12.2l2.5 2.5 4.9-5"/>',
    'x-circle': '<circle cx="12" cy="12" r="8.5"/><path d="M15 9l-6 6M9 9l6 6"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.2L3.5 9"/><path d="M3.5 4v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.2l2.2-2.2"/><path d="M20.5 20v-5h-5"/>',
    filter: '<path d="M3.5 4.5h17l-6.5 7.7v6.3l-4 2v-8.3z"/>',
    link: '<path d="M10 13.5a4.2 4.2 0 0 0 6.3.5l3-3a4.2 4.2 0 0 0-6-6l-1.7 1.7"/><path d="M14 10.5a4.2 4.2 0 0 0-6.3-.5l-3 3a4.2 4.2 0 0 0 6 6l1.7-1.7"/>',
    unlink: '<path d="M16.5 13.2l2.8-2.7a4.2 4.2 0 0 0-6-6l-1.7 1.7"/><path d="M7.5 10.8l-2.8 2.7a4.2 4.2 0 0 0 6 6l1.7-1.7"/><path d="M4 4l2.5 2.5M17.5 17.5L20 20"/>',
    'arrow-right': '<path d="M4.5 12h15"/><path d="M13 5.5l6.5 6.5-6.5 6.5"/>',
    'arrow-left': '<path d="M19.5 12h-15"/><path d="M11 5.5L4.5 12l6.5 6.5"/>',
    'arrow-up': '<path d="M12 19.5v-15"/><path d="M5.5 11L12 4.5 18.5 11"/>',
    'arrow-down': '<path d="M12 4.5v15"/><path d="M5.5 13l6.5 6.5 6.5-6.5"/>',
    'external-link': '<path d="M14 3.5h6.5V10"/><path d="M20.5 3.5L11 13"/><path d="M18 14v4.5A2 2 0 0 1 16 20.5H5.5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2H10"/>',
    move: '<path d="M12 3v18M3 12h18"/><path d="M9 5.5L12 2.5l3 3M9 18.5l3 3 3-3M5.5 9L2.5 12l3 3M18.5 9l3 3-3 3"/>',
    crosshair: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5V8M12 16v4.5M3.5 12H8M16 12h4.5"/>',
    square: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
    circle: '<circle cx="12" cy="12" r="8.5"/>',
    bold: '<path d="M7 4.5h6a3.8 3.8 0 0 1 0 7.5H7z"/><path d="M7 12h7a4 4 0 0 1 0 7.5H7z"/>',
    italic: '<path d="M10 4.5h8M6 19.5h8M14.5 4.5l-5 15"/>',
    keyboard: '<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M6.5 9.5h.01M10 9.5h.01M14 9.5h.01M17.5 9.5h.01M6.5 13h.01M17.5 13h.01M10 13h4M8 15.5h8"/>',
    palette: '<path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.2 0 1.8-.8 1.8-1.7 0-1.3-1-1.6-1-2.6 0-.9.7-1.6 1.7-1.6h2A4 4 0 0 0 20.5 10.6C20.5 6.6 16.7 3.5 12 3.5z"/><circle cx="7.6" cy="11.2" r="1"/><circle cx="10.5" cy="7.4" r="1"/><circle cx="15.2" cy="7.8" r="1"/>',
    code: '<path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5"/>',
    book: '<path d="M4 18.5V5A1.5 1.5 0 0 1 5.5 3.5H20v14H5.8A1.8 1.8 0 0 0 4 19.3v0A1.8 1.8 0 0 0 5.8 21H20"/><path d="M8.5 7.5h7"/>',
    grip: '<circle cx="9" cy="6" r=".8"/><circle cx="15" cy="6" r=".8"/><circle cx="9" cy="12" r=".8"/><circle cx="15" cy="12" r=".8"/><circle cx="9" cy="18" r=".8"/><circle cx="15" cy="18" r=".8"/>',
    maximize: '<path d="M14.5 3.5h6v6M9.5 20.5h-6v-6M20.5 3.5l-7 7M3.5 20.5l7-7"/>',
    minimize: '<path d="M4 14h6v6M20 10h-6V4M14 10l6.5-6.5M3.5 20.5L10 14"/>',
    sliders: '<path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1"/><circle cx="15" cy="6.5" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17.5" r="2"/>',
    play: '<path d="M7 4.5v15l12.5-7.5z"/>',
    valve: '<path d="M3 7v10l18-10v10z"/>',
    pump: '<circle cx="11" cy="13" r="7"/><path d="M11 6h9.5v4"/><path d="M8.5 9.5L15 13l-6.5 3.5z"/>',
    instrument: '<circle cx="12" cy="10" r="6.5"/><path d="M5.5 10h13"/><path d="M12 16.5V21"/>',
    vessel: '<path d="M7 6.5a5 3 0 0 1 10 0v11a5 3 0 0 1-10 0z"/>',
    'arrow-flow': '<path d="M3 12h13"/><path d="M14 7l7 5-7 5z"/>',
    shapes: '<rect x="3.5" y="3.5" width="8" height="8" rx="1.2"/><circle cx="16.5" cy="16.5" r="4"/><path d="M15.5 3.5l5 7h-10z"/>',
  };
  const ICON_ALIASES = { close: 'x', error: 'x-circle', success: 'check-circle', warn: 'alert', warning: 'alert', delete: 'trash', type: 'text', import: 'upload', export: 'download', 'mouse-pointer': 'select', hand: 'pan', gear: 'settings', question: 'help' };
  const warnedIcons = new Set();

  /** SVG markup string of a 24×24 stroke icon (currentColor). */
  UI.icon = function (name, size = 16, cls = '') {
    const key = ICONS[name] ? name : ICON_ALIASES[name];
    const body = key ? ICONS[key] : null;
    if (!body && !warnedIcons.has(name)) { warnedIcons.add(name); console.warn(`[PID.UI] unknown icon "${name}"`); }
    return `<svg class="icon${cls ? ' ' + PID.escapeHTML(cls) : ''}" data-icon="${PID.escapeHTML(name)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body || '<rect x="5" y="5" width="14" height="14" rx="2" stroke-dasharray="2 2"/>'}</svg>`;
  };
  UI.hasIcon = name => !!(ICONS[name] || ICON_ALIASES[name]);
  UI.iconNames = () => Object.keys(ICONS);
  /** Register an extra icon: inner SVG markup for a 24×24 stroke icon. */
  UI.registerIcon = (name, markup) => { ICONS[name] = markup; };

  /* ---------------------------------------------- modal ------------------------------------------------------ */

  const modalStack = [];
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

  function visibleFocusables(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE)).filter(e => e.offsetParent !== null || e === document.activeElement);
  }

  /** Open a modal dialog. Returns {el, backdrop, body, buttons, close(reason)}. A string body is treated as HTML. */
  UI.modal = function (opts = {}) {
    const { title = '', body = '', buttons = [], width = 480, className = '', onClose, closeOnBackdrop = true } = opts;
    const prevFocus = document.activeElement;
    const titleId = PID.uid('mt');
    const backdrop = UI.el('div', { class: 'modal-backdrop', style: { zIndex: 1000 + modalStack.length * 2 } });
    const closeBtn = UI.el('button', { class: 'icon-btn modal-close', type: 'button', 'aria-label': 'Close', html: UI.icon('x', 16) });
    const head = UI.el('div', { class: 'modal-head' }, UI.el('div', { class: 'modal-title', id: titleId }, title), closeBtn);
    const bodyEl = UI.el('div', { class: 'modal-body' });
    if (typeof body === 'string') bodyEl.innerHTML = body;
    else if (body) appendChildren(bodyEl, body);
    const dialog = UI.el('div', {
      class: ['modal', className], role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1',
      style: { width: `min(${typeof width === 'number' ? width + 'px' : width}, calc(100vw - 32px))` },
    }, head, bodyEl);

    let closed = false, busy = false;
    const handle = { el: dialog, backdrop, body: bodyEl, buttons: [], close, primary: null, live: !!opts.live }; // live: it shows the drawing anew after every change of it

    const btnEls = buttons.map(b => {
      const cls = ['btn', b.primary ? 'btn-primary' : '', b.danger ? 'btn-danger' : '', b.className || ''];
      const btn = UI.el('button', { class: cls, type: 'button', disabled: !!b.disabled }, b.icon ? UI.el('span', { class: 'btn-icon', html: UI.icon(b.icon, 14) }) : null, b.label || 'OK');
      btn.addEventListener('click', async () => {
        if (busy || closed) return;
        let keep = false;
        if (typeof b.onClick === 'function') {
          let r;
          try { r = b.onClick(handle); } catch (e) { console.error('[PID.UI] modal button failed:', e); return; }
          if (r && typeof r.then === 'function') {
            busy = true; btnEls.forEach(x => { x.disabled = true; });
            try { r = await r; } catch (e) { console.error('[PID.UI] modal button failed:', e); r = false; }
            busy = false; btnEls.forEach((x, i) => { x.disabled = !!buttons[i].disabled; });
          }
          keep = r === false;
        }
        if (!keep) close(b.value !== undefined ? b.value : b.label);
      });
      if (b.primary && !handle.primary) handle.primary = btn;
      return btn;
    });
    handle.buttons = btnEls;
    if (btnEls.length) {
      const left = [], right = [];
      buttons.forEach((b, i) => (b.left ? left : right).push(btnEls[i]));
      dialog.appendChild(UI.el('div', { class: 'modal-foot' }, left, UI.el('div', { class: 'spacer' }), right));
    }
    backdrop.appendChild(dialog);
    rootEl('modal-root').appendChild(backdrop);
    modalStack.push(handle);
    UI.closeMenus();

    closeBtn.addEventListener('click', () => close('close'));
    let downOnBackdrop = false;
    backdrop.addEventListener('mousedown', e => { downOnBackdrop = e.target === backdrop; });
    backdrop.addEventListener('mouseup', e => {
      if (closeOnBackdrop && downOnBackdrop && e.target === backdrop) close('backdrop');
      downOnBackdrop = false;
    });
    backdrop.addEventListener('keydown', e => {
      if (modalStack[modalStack.length - 1] !== handle) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close('escape'); return; }
      if (e.key === 'Tab') {
        const f = visibleFocusables(dialog);
        if (!f.length) { e.preventDefault(); return; }
        const i = f.indexOf(document.activeElement);
        if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && (i === f.length - 1 || i < 0)) { e.preventDefault(); f[0].focus(); }
      } else if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && !e.altKey) {
        const t = e.target;
        const tag = t && t.tagName;
        const multiline = tag === 'TEXTAREA' || (t && t.isContentEditable);
        // Enter activates a focused button/link natively and adds a line in multi-line fields; Ctrl+Enter submits there
        if (tag === 'BUTTON' || tag === 'A' || (multiline && !(e.ctrlKey || e.metaKey))) { e.stopPropagation(); return; }
        if (handle.primary && !handle.primary.disabled) { e.preventDefault(); handle.primary.click(); }
      }
      e.stopPropagation(); // keys typed inside a modal never reach global shortcuts
    });

    // initial focus: first field, else primary button, else the dialog
    setTimeout(() => {
      if (closed) return;
      const first = dialog.querySelector('[autofocus]') ||
        Array.from(bodyEl.querySelectorAll('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])'))
          .find(x => x.offsetParent !== null);
      const target = first || handle.primary || dialog;
      try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
      if (first && first.tagName === 'INPUT' && /^(text|search|url|email|tel|number|)$/.test(first.type || '') && first.select) first.select();
    }, 0);

    function close(reason) {
      if (closed) return;
      closed = true;
      const i = modalStack.indexOf(handle);
      if (i >= 0) modalStack.splice(i, 1);
      backdrop.classList.add('leaving');
      backdrop.remove();
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
      if (typeof onClose === 'function') {
        try { onClose(reason); } catch (e) { console.error('[PID.UI] modal onClose failed:', e); }
      }
    }
    return handle;
  };
  // Keys pressed while focus is outside the top modal (e.g. after clicking its backdrop): Escape closes it, Tab moves
  // focus back into it, and nothing reaches the global shortcut handlers.
  document.addEventListener('keydown', e => {
    const top = modalStack[modalStack.length - 1];
    if (!top || top.backdrop.contains(e.target) || UI.isMenuOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); top.close('escape'); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      const f = visibleFocusables(top.el);
      (f[0] || top.el).focus();
    }
    e.stopPropagation();
  }, true);

  UI.isModalOpen = () => modalStack.length > 0;
  /** The top-most open modal handle (or null). */
  UI.topModal = () => modalStack[modalStack.length - 1] || null;
  UI.closeAllModals = () => { while (modalStack.length) modalStack[modalStack.length - 1].close('closeAll'); };

  function messageNode(message) {
    if (message instanceof Node) return message;
    return UI.el('div', { class: 'dialog-message' }, String(message === undefined || message === null ? '' : message));
  }

  /** Confirmation dialog -> Promise<boolean>. */
  UI.confirm = function (message, opts = {}) {
    const { title = 'Confirm', okLabel = 'OK', cancelLabel = 'Cancel', danger = false } = opts;
    return new Promise(resolve => {
      let result = false;
      UI.modal({
        title, body: messageNode(message), width: opts.width || 420, className: 'modal-confirm',
        buttons: [
          { label: cancelLabel, onClick: () => { result = false; } },
          { label: okLabel, primary: true, danger, onClick: () => { result = true; } },
        ],
        onClose: () => resolve(result),
      });
    });
  };

  /** Text input dialog -> Promise<string|null> (null when cancelled). */
  UI.prompt = function (message, value = '', opts = {}) {
    const { title = 'Input', placeholder = '', okLabel = 'OK', cancelLabel = 'Cancel', required = false } = opts;
    return new Promise(resolve => {
      let result = null;
      const input = UI.el('input', { class: 'input', type: 'text', value: value === null || value === undefined ? '' : String(value), placeholder, spellcheck: 'false' });
      const err = UI.el('div', { class: 'field-error' });
      const body = UI.el('div', { class: 'stack' }, message ? messageNode(message) : null, input, err);
      UI.modal({
        title, body, width: opts.width || 420, className: 'modal-prompt',
        buttons: [
          { label: cancelLabel, onClick: () => { result = null; } },
          {
            label: okLabel, primary: true, onClick: () => {
              if (required && !input.value.trim()) {
                input.classList.add('invalid'); err.textContent = 'A value is required.'; input.focus();
                return false;
              }
              result = input.value;
              return true;
            },
          },
        ],
        onClose: () => resolve(result),
      });
    });
  };

  function normOptions(options) {
    return (options || []).map(o => {
      if (Array.isArray(o)) return { value: o[0], label: o[1] !== undefined ? o[1] : String(o[0]) };
      if (o && typeof o === 'object') return { value: o.value, label: o.label !== undefined ? o.label : String(o.value), disabled: o.disabled };
      return { value: o, label: String(o) };
    });
  }
  UI.normOptions = normOptions;

  /** Build a form control for a field definition. Returns {el (wrapper), control, get(), set(v), field}. */
  UI.fieldControl = function (f, value) {
    const id = PID.uid('fld');
    const type = f.type || 'text';
    let control, get, set;
    if (type === 'select') {
      const opts = normOptions(f.options);
      control = UI.el('select', { class: 'select', id, disabled: !!f.disabled });
      opts.forEach((o, i) => control.appendChild(UI.el('option', { value: String(i), disabled: !!o.disabled }, o.label)));
      get = () => { const o = opts[+control.value]; return o ? o.value : null; };
      set = v => { const i = opts.findIndex(o => String(o.value) === String(v)); control.value = String(i >= 0 ? i : 0); };
    } else if (type === 'checkbox') {
      control = UI.el('input', { type: 'checkbox', class: 'checkbox', id, disabled: !!f.disabled });
      get = () => control.checked;
      set = v => { control.checked = !!v; };
    } else if (type === 'textarea') {
      control = UI.el('textarea', { class: 'input', id, rows: f.rows || 3, placeholder: f.placeholder || '', disabled: !!f.disabled, spellcheck: 'false' });
      get = () => control.value;
      set = v => { control.value = v === null || v === undefined ? '' : String(v); };
    } else if (type === 'number') {
      control = UI.el('input', { class: 'input', type: 'number', id, min: f.min, max: f.max, step: f.step || 'any', placeholder: f.placeholder || '', disabled: !!f.disabled });
      get = () => (control.value === '' ? null : +control.value);
      set = v => { control.value = v === null || v === undefined || v === '' ? '' : String(v); };
    } else if (type === 'color') {
      control = UI.el('input', { class: 'input input-color', type: 'color', id, disabled: !!f.disabled });
      get = () => control.value;
      set = v => { control.value = /^#[0-9a-f]{6}$/i.test(v || '') ? v : (f.default && /^#[0-9a-f]{6}$/i.test(f.default) ? f.default : '#000000'); };
    } else {
      control = UI.el('input', { class: 'input', type: type === 'text' ? 'text' : type, id, placeholder: f.placeholder || '', disabled: !!f.disabled, readonly: !!f.readonly, spellcheck: 'false' });
      get = () => control.value;
      set = v => { control.value = v === null || v === undefined ? '' : String(v); };
    }
    set(value !== undefined ? value : f.default);
    let el;
    if (type === 'checkbox') {
      el = UI.el('div', { class: 'field field-check' }, UI.el('label', { class: 'checkbox-label', for: id }, control, UI.el('span', null, f.label || f.key)));
    } else {
      el = UI.el('div', { class: 'field' }, UI.el('label', { for: id }, f.label || f.key, f.required ? UI.el('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null), control);
    }
    if (f.hint) el.appendChild(UI.el('div', { class: 'field-hint' }, f.hint));
    const err = UI.el('div', { class: 'field-error' });
    el.appendChild(err);
    if (f.half) el.classList.add('half');
    return {
      el, control, get, set, field: f,
      setError(msg) { err.textContent = msg || ''; control.classList.toggle('invalid', !!msg); el.classList.toggle('has-error', !!msg); },
    };
  };

  /** Form dialog -> Promise<values|null>. Fields: {key, label, type, options, placeholder, required, rows, hint, half, validate}. */
  UI.form = function (opts = {}) {
    const { title = '', fields = [], values = {}, okLabel = 'OK', cancelLabel = 'Cancel', description } = opts;
    return new Promise(resolve => {
      let result = null;
      const ctrls = [];
      const grid = UI.el('div', { class: 'form-grid' });
      for (const f of fields) {
        if (!f) continue;
        if (f.type === 'note' || f.type === 'static') { grid.appendChild(UI.el('div', { class: 'form-note' }, f.label || f.text || '')); continue; }
        const c = UI.fieldControl(f, values[f.key]);
        c.control.addEventListener('input', () => c.setError(''));
        c.control.addEventListener('change', () => c.setError(''));
        ctrls.push(c);
        grid.appendChild(c.el);
      }
      const body = UI.el('div', { class: 'stack' }, description ? UI.el('div', { class: 'dialog-message dim' }, description) : null, grid);
      UI.modal({
        title, body, width: opts.width || 460, className: ['modal-form', opts.className],
        buttons: [
          { label: cancelLabel, onClick: () => { result = null; } },
          {
            label: okLabel, primary: true, onClick: () => {
              const out = Object.assign({}, values);
              let firstBad = null;
              for (const c of ctrls) {
                const v = c.get();
                out[c.field.key] = v;
                let msg = '';
                const empty = v === null || v === undefined || (typeof v === 'string' && !v.trim());
                if (c.field.required && empty && c.field.type !== 'checkbox') msg = `${c.field.label || c.field.key} is required.`;
                else if (c.field.type === 'number' && v !== null && ((c.field.min !== undefined && v < c.field.min) || (c.field.max !== undefined && v > c.field.max))) {
                  msg = `Enter a value${c.field.min !== undefined ? ' ≥ ' + c.field.min : ''}${c.field.max !== undefined ? ' ≤ ' + c.field.max : ''}.`;
                }
                if (!msg && typeof c.field.validate === 'function') msg = c.field.validate(v, out) || '';
                c.setError(msg);
                if (msg && !firstBad) firstBad = c;
              }
              if (firstBad) { firstBad.control.focus(); return false; }
              result = out;
              return true;
            },
          },
        ],
        onClose: () => resolve(result),
      });
    });
  };

  /* ---------------------------------------------- toast ------------------------------------------------------ */

  const TOAST_ICONS = { info: 'info', success: 'check-circle', warn: 'alert', error: 'x-circle' };
  /** Show a toast. opts: {type, timeout (0 = sticky), action:{label, onClick}}. Returns {el, close()}. */
  UI.toast = function (message, opts = {}) {
    const alias = { warning: 'warn', danger: 'error', ok: 'success' };
    const type = TOAST_ICONS[alias[opts.type] || opts.type] ? (alias[opts.type] || opts.type) : 'info';
    const timeout = opts.timeout !== undefined ? opts.timeout : (type === 'error' ? 4500 : 2500);
    const root = rootEl('toast-root');
    root.setAttribute('aria-live', 'polite');
    const el = UI.el('div', { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' },
      UI.el('span', { class: 'toast-icon', html: UI.icon(TOAST_ICONS[type], 16) }),
      UI.el('span', { class: 'toast-msg' }, String(message)));
    let timer = null, closed = false;
    const close = () => {
      if (closed) return;
      closed = true; clearTimeout(timer);
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 180);
    };
    if (opts.action && opts.action.label) {
      el.appendChild(UI.el('button', {
        class: 'btn btn-sm btn-ghost toast-action', type: 'button',
        onClick: () => { try { opts.action.onClick && opts.action.onClick(); } finally { close(); } },
      }, opts.action.label));
    }
    el.appendChild(UI.el('button', { class: 'toast-close', type: 'button', 'aria-label': 'Dismiss', html: UI.icon('x', 14), onClick: close }));
    const arm = () => { clearTimeout(timer); if (timeout > 0) timer = setTimeout(close, timeout); };
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', arm);
    root.appendChild(el);
    const live = Array.from(root.querySelectorAll('.toast:not(.leaving)'));
    if (live.length > 4) live.slice(0, live.length - 4).forEach(t => { t.classList.add('leaving'); setTimeout(() => t.remove(), 180); });
    arm();
    return { el, close };
  };

  /* ---------------------------------------------- menus ------------------------------------------------------ */

  let menuState = null; // {menus: [{el, items, parentItem}], anchor, prevFocus}

  function resolveItem(it) {
    if (!it || it === '-' || !it.command) return it;
    const cmd = Commands.get(it.command);
    return Object.assign({}, it, {
      label: it.label || (cmd ? cmd.label : it.command),
      icon: it.icon !== undefined ? it.icon : (cmd && cmd.icon),
      shortcut: it.shortcut !== undefined ? it.shortcut : (cmd && cmd.shortcut ? Commands.format(cmd.shortcut) : ''),
      disabled: it.disabled || !Commands.isEnabled(it.command),
      checked: it.checked !== undefined ? it.checked : (cmd && cmd.checked ? Commands.isChecked(it.command) : undefined),
      onClick: it.onClick || (() => Commands.run(it.command, it.args)),
    });
  }

  function buildMenu(items, level) {
    const menu = UI.el('div', { class: 'menu', role: 'menu', tabindex: '-1', dataset: { level: String(level) } });
    const resolved = (items || []).map(resolveItem).filter(Boolean);
    // drop leading/trailing/double separators
    const clean = resolved.filter((it, i, arr) => it !== '-' || (i > 0 && i < arr.length - 1 && arr[i - 1] !== '-'));
    clean.forEach(it => {
      if (it === '-' || it.type === 'separator') { menu.appendChild(UI.el('div', { class: 'menu-sep', role: 'separator' })); return; }
      if (it.type === 'header') { menu.appendChild(UI.el('div', { class: 'menu-header' }, it.label)); return; }
      const hasKids = Array.isArray(it.children) && it.children.length > 0;
      const iconHTML = it.checked ? UI.icon('check', 14) : (it.icon ? UI.icon(it.icon, 14) : '');
      const row = UI.el('div', {
        class: ['menu-item', it.disabled ? 'disabled' : '', it.danger ? 'danger' : '', hasKids ? 'menu-sub' : '', it.checked ? 'checked' : ''],
        role: it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem', tabindex: '-1',
        'aria-disabled': it.disabled ? 'true' : null, 'aria-checked': it.checked !== undefined ? String(!!it.checked) : null,
        'aria-haspopup': hasKids ? 'menu' : null, title: it.title || null,
      },
      UI.el('span', { class: 'menu-icon', html: iconHTML }),
      UI.el('span', { class: 'menu-label' }, it.label || ''),
      UI.el('span', { class: 'menu-shortcut' }, it.shortcut ? Commands.format(it.shortcut) : ''),
      UI.el('span', { class: 'menu-arrow', html: hasKids ? UI.icon('chevron-right', 12) : '' }));
      row._item = it;
      menu.appendChild(row);
    });
    menu.addEventListener('mousemove', e => {
      const row = e.target.closest('.menu-item');
      if (!row || row.classList.contains('focused')) return;
      setFocused(menu, row);
      clearTimeout(menu._subTimer);
      menu._subTimer = setTimeout(() => {
        if (!menuState) return;
        if (row._item && row._item.children && !row.classList.contains('disabled')) openSubmenu(menu, row);
        else closeSubmenusAfter(menu);
      }, 140);
    });
    menu.addEventListener('click', e => {
      const row = e.target.closest('.menu-item');
      if (!row) return;
      e.stopPropagation();
      activate(menu, row);
    });
    menu.addEventListener('contextmenu', e => e.preventDefault());
    return menu;
  }

  function setFocused(menu, row) {
    menu.querySelectorAll('.menu-item.focused').forEach(r => r.classList.remove('focused'));
    if (row) { row.classList.add('focused'); try { row.focus({ preventScroll: true }); } catch (e) { row.focus(); } }
  }
  function menuLevel(menu) { return menuState ? menuState.menus.findIndex(m => m.el === menu) : -1; }
  function closeSubmenusAfter(menu) {
    if (!menuState) return;
    const i = menuLevel(menu);
    if (i < 0) return;
    menuState.menus.splice(i + 1).forEach(m => { m.el.remove(); if (m.parentRow) m.parentRow.classList.remove('open'); });
  }
  function openSubmenu(menu, row) {
    if (!menuState) return;
    const lvl = menuLevel(menu);
    const existing = menuState.menus[lvl + 1];
    if (existing && existing.parentRow === row) return existing;
    closeSubmenusAfter(menu);
    const sub = buildMenu(row._item.children, lvl + 1);
    rootEl('menu-root').appendChild(sub);
    row.classList.add('open');
    const r = row.getBoundingClientRect();
    const w = sub.offsetWidth, h = sub.offsetHeight;
    const parentEntry = menuState.menus[lvl];
    // keep cascading in the direction the parent opened; flip when there is no room
    const rightX = r.right - 2, leftX = r.left - w + 2;
    const fitsRight = rightX + w <= window.innerWidth - 4, fitsLeft = leftX >= 4;
    const dir = parentEntry && parentEntry.dir === 'left' ? (fitsLeft ? 'left' : 'right') : (fitsRight ? 'right' : (fitsLeft ? 'left' : 'right'));
    const x = dir === 'left' ? leftX : Math.min(rightX, Math.max(4, window.innerWidth - w - 4));
    let y = r.top - 5;
    if (y + h > window.innerHeight - 4) y = Math.max(4, window.innerHeight - h - 4);
    sub.style.left = Math.round(x) + 'px'; sub.style.top = Math.round(y) + 'px';
    const entry = { el: sub, parentRow: row, dir };
    menuState.menus.push(entry);
    return entry;
  }
  function activate(menu, row) {
    const it = row._item;
    if (!it || row.classList.contains('disabled')) return;
    if (it.children && it.children.length) {
      const sub = openSubmenu(menu, row);
      const first = sub && sub.el.querySelector('.menu-item:not(.disabled)');
      if (first) setFocused(sub.el, first);
      return;
    }
    UI.closeMenus();
    if (typeof it.onClick === 'function') {
      try { it.onClick(it); } catch (e) { console.error('[PID.UI] menu action failed:', e); }
    }
  }
  function onMenuKey(e) {
    if (!menuState) return;
    const top = menuState.menus[menuState.menus.length - 1];
    if (!top) return;
    const menu = top.el;
    const rows = Array.from(menu.querySelectorAll('.menu-item:not(.disabled)'));
    const cur = menu.querySelector('.menu-item.focused');
    const idx = rows.indexOf(cur);
    let handled = true;
    switch (e.key) {
      case 'ArrowDown': setFocused(menu, rows[(idx + 1) % rows.length] || null); break;
      case 'ArrowUp': setFocused(menu, rows[(idx - 1 + rows.length) % rows.length] || null); break;
      case 'Home': setFocused(menu, rows[0] || null); break;
      case 'End': setFocused(menu, rows[rows.length - 1] || null); break;
      case 'ArrowRight':
        if (cur && cur._item && cur._item.children && !cur.classList.contains('disabled')) activate(menu, cur);
        else if (menuState.onArrow) menuState.onArrow('right'); // e.g. menubar: move to the next top-level menu
        break;
      case 'ArrowLeft':
        if (menuState.menus.length > 1) {
          const parent = menuState.menus[menuState.menus.length - 2];
          const pr = top.parentRow;
          closeSubmenusAfter(parent.el);
          setFocused(parent.el, pr);
        } else if (menuState.onArrow) menuState.onArrow('left');
        break;
      case 'Enter': case ' ':
        if (cur) activate(menu, cur);
        break;
      case 'Escape':
        if (menuState.menus.length > 1) {
          const parent = menuState.menus[menuState.menus.length - 2];
          const pr = top.parentRow;
          closeSubmenusAfter(parent.el);
          setFocused(parent.el, pr);
        } else UI.closeMenus();
        break;
      case 'Tab': UI.closeMenus(); handled = false; break;
      default: {
        if (MODIFIER_KEYS.indexOf(e.key) >= 0) return; // a lone modifier press changes nothing
        if (e.ctrlKey || e.metaKey || e.altKey) { UI.closeMenus(); return; } // shortcut: close the menu, let it run
        // every other key is kept from the global shortcut handlers while a menu is open;
        // a printable character jumps to the next item whose label starts with it (type-ahead)
        if (e.key && e.key.length === 1) {
          e.preventDefault();
          const ch = e.key.toLowerCase();
          const start = idx < 0 ? 0 : idx + 1;
          for (let k = 0; k < rows.length; k++) {
            const r = rows[(start + k) % rows.length];
            const lbl = r.querySelector('.menu-label');
            if (lbl && lbl.textContent.trim().toLowerCase().startsWith(ch)) { setFocused(menu, r); break; }
          }
        }
        e.stopPropagation();
        return;
      }
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }
  const MODIFIER_KEYS = ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS'];
  function onOutsidePointer(e) {
    if (!menuState) return;
    const t = e.target;
    if (menuState.menus.some(m => m.el.contains(t))) return;
    if (menuState.anchor && menuState.anchor.contains(t)) return; // anchor click toggles via dropdown()
    UI.closeMenus();
  }
  function onOutsideWheel(e) {
    if (!menuState) return;
    if (menuState.menus.some(m => m.el.contains(e.target))) return;
    UI.closeMenus();
  }
  const onWindowChange = () => UI.closeMenus();

  function openRootMenu(items, x, y, opts = {}) {
    UI.closeMenus();
    const menu = buildMenu(items, 0);
    if (opts.className) menu.classList.add(opts.className);
    rootEl('menu-root').appendChild(menu);
    menuState = {
      menus: [{ el: menu, parentRow: null }], anchor: opts.anchor || null, prevFocus: document.activeElement,
      onArrow: typeof opts.onArrow === 'function' ? opts.onArrow : null,
    };
    const w = menu.offsetWidth, h = menu.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    if (opts.anchorRect) {
      const r = opts.anchorRect;
      x = opts.align === 'right' ? r.right - w : r.left;
      y = r.bottom + 2;
      if (y + h > vh - 4 && r.top - h - 2 >= 4) y = r.top - h - 2;
    } else {
      if (x + w > vw - 4) x = Math.max(4, x - w);
      if (y + h > vh - 4) y = Math.max(4, Math.min(y - h, vh - h - 4));
    }
    x = PID.clamp(x, 4, Math.max(4, vw - w - 4));
    y = PID.clamp(y, 4, Math.max(4, vh - h - 4));
    menu.style.left = Math.round(x) + 'px';
    menu.style.top = Math.round(y) + 'px';
    if (opts.anchor) { opts.anchor.classList.add('open'); opts.anchor.setAttribute('aria-expanded', 'true'); }
    document.addEventListener('keydown', onMenuKey, true);
    document.addEventListener('pointerdown', onOutsidePointer, true);
    document.addEventListener('wheel', onOutsideWheel, true);
    window.addEventListener('blur', onWindowChange);
    window.addEventListener('resize', onWindowChange);
    try { menu.focus({ preventScroll: true }); } catch (e) { menu.focus(); }
    if (opts.focusFirst) { const first = menu.querySelector('.menu-item:not(.disabled)'); if (first) setFocused(menu, first); }
    const handle = { el: menu, close: () => { if (menuState && menuState.menus[0] && menuState.menus[0].el === menu) UI.closeMenus(); } };
    return handle;
  }

  /** Context menu at client coordinates. Items: {label, icon, shortcut, disabled, checked, danger, onClick, children,
   *  command, args, title} | '-' | {type:'header', label}. opts: {className, focusFirst, onArrow(dir)} — onArrow is
   *  called with 'left'|'right' when the arrow keys cannot move inside the menu (menubar navigation).
   *  While a menu is open it receives all keys: arrows/Home/End/Enter/Space/Escape navigate, a printable character
   *  jumps to the next matching item, a Ctrl/Alt/Meta chord closes the menu and passes on to the shortcuts. */
  UI.contextMenu = (clientX, clientY, items, opts = {}) => openRootMenu(items, clientX, clientY, opts);
  /** Dropdown below an anchor element; calling again for the same anchor toggles it closed (returns null). */
  UI.dropdown = function (anchorEl, items, opts = {}) {
    if (menuState && menuState.anchor === anchorEl) { UI.closeMenus(); return null; }
    return openRootMenu(items, 0, 0, Object.assign({}, opts, { anchor: anchorEl, anchorRect: anchorEl.getBoundingClientRect() }));
  };
  UI.isMenuOpen = () => !!menuState;
  /** The anchor element of the open dropdown (or null). */
  UI.menuAnchor = () => (menuState ? menuState.anchor : null);
  UI.closeMenus = function () {
    if (!menuState) return;
    const st = menuState;
    menuState = null;
    const ae = document.activeElement;
    const focusInMenu = !ae || ae === document.body || st.menus.some(m => m.el.contains(ae));
    st.menus.forEach(m => { clearTimeout(m.el._subTimer); m.el.remove(); });
    if (st.anchor) { st.anchor.classList.remove('open'); st.anchor.setAttribute('aria-expanded', 'false'); }
    document.removeEventListener('keydown', onMenuKey, true);
    document.removeEventListener('pointerdown', onOutsidePointer, true);
    document.removeEventListener('wheel', onOutsideWheel, true);
    window.removeEventListener('blur', onWindowChange);
    window.removeEventListener('resize', onWindowChange);
    const pf = st.prevFocus;
    if (focusInMenu && pf && typeof pf.focus === 'function' && document.contains(pf)) {
      try { pf.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  };

  /* ---------------------------------------------- files ------------------------------------------------------ */

  /** Trigger a browser download of a string or Blob. */
  UI.download = function (filename, data, mime = 'text/plain') {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime + (/^text\/|json|xml|svg/.test(mime) && !/charset/.test(mime) ? ';charset=utf-8' : '') });
    const url = URL.createObjectURL(blob);
    const a = UI.el('a', { href: url, download: filename || 'download', style: 'display:none' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  /** Let the user pick a file -> Promise<File|null> (File[] with {multiple:true}). */
  UI.pickFile = function (accept = '.json', opts = {}) {
    return new Promise(resolve => {
      const input = UI.el('input', { type: 'file', accept: accept || null, multiple: !!opts.multiple, style: 'position:fixed;left:-9999px;top:0;opacity:0' });
      let done = false;
      const finish = v => {
        if (done) return;
        done = true;
        window.removeEventListener('focus', onFocus);
        input.remove();
        resolve(v);
      };
      const result = () => {
        const files = Array.from(input.files || []);
        if (!files.length) return null;
        return opts.multiple ? files : files[0];
      };
      const onFocus = () => setTimeout(() => { if (!done && !(input.files && input.files.length)) finish(null); }, 600);
      input.addEventListener('change', () => finish(result()));
      input.addEventListener('cancel', () => finish(null));
      document.body.appendChild(input);
      setTimeout(() => window.addEventListener('focus', onFocus), 100);
      input.click();
    });
  };
  UI.readText = file => (file && file.text ? file.text() : new Promise((resolve, reject) => {
    const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsText(file);
  }));
  UI.readDataURL = file => new Promise((resolve, reject) => {
    const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(file);
  });

  const NON_TEXT_INPUTS = ['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'color'];
  /** True when keyboard focus is in a text-entry control (input, textarea, select, contenteditable). */
  UI.isTyping = function (event) {
    let t = event && event.target && event.target.nodeType === 1 ? event.target : document.activeElement;
    if (!t || !t.tagName) return false;
    if (t.isContentEditable) return true;
    const tag = t.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') return NON_TEXT_INPUTS.indexOf((t.type || 'text').toLowerCase()) < 0;
    return false;
  };
})(window.PID);
