/* P&ID Designer — designer.js
 * Component Designer: a modal drawing surface for user-made symbols. Custom symbols use exactly the same
 * definition / primitive schema as the built-in library (ARCHITECTURE.md §2.3), so they behave like any other
 * component (ports, tags, pipes, properties, legend). PID.Designer.open(defOrNull, {mode:'new'|'edit'|'copy'})
 * resolves the saved definition (or null when cancelled).
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const G = PID.Geom;
  const SY = PID.Symbols;
  const el = (...a) => UI.el(...a);
  const icon = (name, size) => UI.icon(name, size || 16);
  const fmt = (v, d) => PID.fmt(v, d === undefined ? 3 : d);
  const r4 = v => Math.round((+v || 0) * 1e4) / 1e4;

  const MY = 'My Components';
  const PREVIEW_ID = 'custom.__designer_preview__';
  const LIB_FORMAT = 'pid-designer-library';
  const SNAP_SIZES = [1, 2.5, 5, 10];
  const ZMIN = 0.4, ZMAX = 80;
  const HIT_PX = 7;           // pick tolerance in screen px
  const SNAP_PX = 7;          // feature-snap tolerance in screen px
  const IMG_WARN = 300 * 1024;
  const STD_KEYS = {
    equipment: ['service', 'data', 'designPressure', 'designTemp', 'material', 'lining', 'eqType'],
    instrument: ['fn', 'loop', 'loc'],
    inline: ['size'],
  };
  const DIRS = ['N', 'E', 'S', 'W', 'any'];
  const FIELD_TYPES = ['text', 'number', 'select', 'checkbox', 'textarea', 'color'];
  const FOCUSABLE = 'input, select, textarea, button';
  const DASH_OPTS = [['', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['dashdot', 'Dash-dot'], ['custom', 'Custom…']];

  const TOOLS = [
    { id: 'select', key: 'V', icon: 'select', label: 'Select', hint: 'Click to select, Shift-click to add, drag for a marquee. Drag handles to resize.' },
    { id: 'line', key: 'L', icon: 'line', label: 'Line', hint: 'Drag (or click two points) to draw a line. Shift = 45° steps, Alt = no snap.' },
    { id: 'polyline', key: 'P', icon: 'd-polyline', label: 'Polyline', hint: 'Click points; double-click or Enter to finish, Backspace removes the last point.' },
    { id: 'rect', key: 'R', icon: 'rect', label: 'Rectangle', hint: 'Drag to draw a rectangle. Shift = square.' },
    { id: 'ellipse', key: 'E', icon: 'ellipse', label: 'Ellipse', hint: 'Drag to draw an ellipse. Shift = circle.' },
    { id: 'circle', key: 'C', icon: 'circle', label: 'Circle', hint: 'Press at the centre and drag out the radius.' },
    { id: 'arc', key: 'A', icon: 'd-arc', label: 'Arc', hint: 'Click the centre, then the start point, then the end point. Shift = 45° steps.' },
    { id: 'polygon', key: 'G', icon: 'd-polygon', label: 'Polygon', hint: 'Click points; double-click or Enter closes the polygon. Regular polygons: see the inspector.' },
    { id: 'text', key: 'T', icon: 'text', label: 'Text', hint: 'Click to place a text; edit it in the inspector.' },
    { id: 'port', key: 'O', icon: 'd-port', label: 'Port', hint: 'Click on or near the outline to add a connection port. The direction follows the nearest box edge.' },
  ];
  const TOOL_BY_KEY = {};
  TOOLS.forEach(t => { TOOL_BY_KEY[t.key] = t.id; });

  const EXTRA_ICONS = {
    'd-polyline': '<path d="M3.5 17.5l5-8.5 5.5 6 6.5-10"/><circle cx="3.5" cy="17.5" r="1.3"/><circle cx="20.5" cy="5" r="1.3"/>',
    'd-arc': '<path d="M4 18a8 8 0 0 1 16 0"/><path d="M12 18h.01"/><path d="M12 18L18 12.5" stroke-dasharray="2 2"/>',
    'd-polygon': '<path d="M12 3.2l8.4 6.1-3.2 9.9H6.8L3.6 9.3z"/>',
    'd-port': '<path d="M8 3.5v17"/><circle cx="8" cy="12" r="2.6"/><path d="M10.6 12H20"/><path d="M16.8 8.8L20 12l-3.2 3.2"/>',
    'd-svg': '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/><path d="M9.5 12.5L8 14.5l1.5 2M14.5 12.5l1.5 2-1.5 2"/>',
    'd-outline': '<rect x="4" y="5" width="16" height="14" rx="1.5" stroke-width="1.2"/><circle cx="12" cy="12" r="4" stroke-width="1.2"/><path d="M2 12h3M19 12h3" stroke-width="1.2"/>',
    'd-front': '<rect x="8" y="8" width="11" height="11" rx="1.5" fill="currentColor" fill-opacity=".18"/><path d="M5 15V6a1 1 0 0 1 1-1h9"/>',
    'd-back': '<rect x="5" y="5" width="11" height="11" rx="1.5"/><path d="M19 9v9a1 1 0 0 1-1 1H9"/>',
  };

  const clipboard = { shapes: [], ports: [] }; // survives designer sessions (copy between symbols)
  let S = null; // the open designer session

  /* ================================================================================================================
   * Geometry of primitives
   * ============================================================================================================== */

  const isAxis = m => Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9;
  const isSwap = m => Math.abs(m[0]) < 1e-9 && Math.abs(m[3]) < 1e-9;
  function isSimilar(m) {
    const [a, b, c, d] = m;
    const n = a * a + b * b + c * c + d * d || 1;
    return Math.abs((a * a + b * b) - (c * c + d * d)) < 1e-6 * n && Math.abs(a * c + b * d) < 1e-6 * n;
  }
  const detOf = m => m[0] * m[3] - m[1] * m[2];
  const scaleOf = m => Math.sqrt(Math.abs(detOf(m)));
  const ap = (m, x, y) => { const p = G.apply(m, +x || 0, +y || 0); return [r4(p.x), r4(p.y)]; };

  function arcD(cx, cy, r, a0, a1) {
    const d = a1 - a0;
    const pt = a => { const t = a * Math.PI / 180; return `${fmt(cx + r * Math.cos(t), 4)} ${fmt(cy + r * Math.sin(t), 4)}`; };
    if (Math.abs(d) >= 360 - 1e-9) return `M${pt(a0)} A${fmt(r, 4)} ${fmt(r, 4)} 0 1 1 ${pt(a0 + 180)} A${fmt(r, 4)} ${fmt(r, 4)} 0 1 1 ${pt(a0)}`;
    return `M${pt(a0)} A${fmt(r, 4)} ${fmt(r, 4)} 0 ${Math.abs(d) > 180 ? 1 : 0} ${d > 0 ? 1 : 0} ${pt(a1)}`;
  }
  function ellipseD(cx, cy, rx, ry) {
    return `M${fmt(cx - rx, 4)} ${fmt(cy, 4)} A${fmt(rx, 4)} ${fmt(ry, 4)} 0 1 0 ${fmt(cx + rx, 4)} ${fmt(cy, 4)} A${fmt(rx, 4)} ${fmt(ry, 4)} 0 1 0 ${fmt(cx - rx, 4)} ${fmt(cy, 4)} Z`;
  }

  /** Apply an affine map to a primitive and return the transformed copy (the type can change, e.g. a rotated
   *  rect becomes a polygon). opts.textScale overrides the font-size factor of text. */
  function transformShape(p, m, opts = {}) {
    const q = PID.clone(p);
    const n = v => +v || 0;
    const s = scaleOf(m);
    const toPath = d => { const out = Object.assign({}, q, { t: 'path', d: PID.Geom.transformPath(d, m) }); ['x', 'y', 'w', 'h', 'rx', 'ry', 'cx', 'cy', 'r', 'a0', 'a1', 'pts', 'x1', 'y1', 'x2', 'y2'].forEach(k => delete out[k]); return out; };
    switch (p.t) {
      case 'line': {
        const a = ap(m, p.x1, p.y1), b = ap(m, p.x2, p.y2);
        Object.assign(q, { x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
        break;
      }
      case 'polyline': case 'polygon':
        q.pts = (p.pts || []).map(pt => ap(m, pt[0], pt[1]));
        break;
      case 'path':
        q.d = PID.Geom.transformPath(p.d || '', m);
        break;
      case 'rect': {
        const x = n(p.x), y = n(p.y), w = n(p.w), h = n(p.h);
        if (isAxis(m) || isSwap(m)) {
          const a = ap(m, x, y), b = ap(m, x + w, y + h);
          Object.assign(q, { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: r4(Math.abs(b[0] - a[0])), h: r4(Math.abs(b[1] - a[1])) });
          if (p.rx) q.rx = r4(n(p.rx) * s);
          if (p.ry) q.ry = r4(n(p.ry) * s);
        } else {
          const out = Object.assign({}, q, { t: 'polygon', pts: [ap(m, x, y), ap(m, x + w, y), ap(m, x + w, y + h), ap(m, x, y + h)] });
          ['x', 'y', 'w', 'h', 'rx', 'ry'].forEach(k => delete out[k]);
          return out;
        }
        break;
      }
      case 'circle': case 'ellipse': {
        const cx = n(p.cx), cy = n(p.cy);
        const rx = p.t === 'circle' ? Math.abs(n(p.r)) : Math.abs(n(p.rx));
        const ry = p.t === 'circle' ? Math.abs(n(p.r)) : Math.abs(n(p.ry));
        const c = ap(m, cx, cy);
        let nrx, nry;
        if (isAxis(m)) { nrx = rx * Math.abs(m[0]); nry = ry * Math.abs(m[3]); }
        else if (isSwap(m)) { nrx = ry * Math.abs(m[2]); nry = rx * Math.abs(m[1]); }
        else if (p.t === 'circle' && isSimilar(m)) { nrx = nry = rx * s; }
        else return toPath(ellipseD(cx, cy, rx, ry));
        if (Math.abs(nrx - nry) < 1e-6) {
          const out = Object.assign({}, q, { t: 'circle', cx: c[0], cy: c[1], r: r4(nrx) });
          delete out.rx; delete out.ry;
          return out;
        }
        const out = Object.assign({}, q, { t: 'ellipse', cx: c[0], cy: c[1], rx: r4(nrx), ry: r4(nry) });
        delete out.r;
        return out;
      }
      case 'arc': {
        const cx = n(p.cx), cy = n(p.cy), r = Math.abs(n(p.r)), a0 = n(p.a0), a1 = n(p.a1);
        if (!isSimilar(m)) return toPath(arcD(cx, cy, r, a0, a1));
        const c = ap(m, cx, cy);
        const t0 = a0 * Math.PI / 180;
        const p0 = ap(m, cx + r * Math.cos(t0), cy + r * Math.sin(t0));
        const na0 = Math.atan2(p0[1] - c[1], p0[0] - c[0]) * 180 / Math.PI;
        const sign = detOf(m) < 0 ? -1 : 1;
        Object.assign(q, { cx: c[0], cy: c[1], r: r4(r * s), a0: r4(na0), a1: r4(na0 + (a1 - a0) * sign) });
        break;
      }
      case 'text': {
        const a = ap(m, p.x, p.y);
        q.x = a[0]; q.y = a[1];
        const k = opts.textScale !== undefined ? opts.textScale : s;
        q.size = r4(Math.max(1, (+p.size || 10) * k));
        if (isAxis(m) && m[0] < 0 && (p.anchor === 'start' || p.anchor === 'end')) q.anchor = p.anchor === 'start' ? 'end' : 'start';
        break;
      }
      case 'image': {
        const x = n(p.x), y = n(p.y), w = n(p.w), h = n(p.h);
        if (isAxis(m)) {
          const a = ap(m, x, y), b = ap(m, x + w, y + h);
          Object.assign(q, { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: r4(Math.abs(b[0] - a[0])), h: r4(Math.abs(b[1] - a[1])) });
        } else { // images cannot rotate: keep the picture upright, move its centre
          const c = ap(m, x + w / 2, y + h / 2);
          Object.assign(q, { x: r4(c[0] - w * s / 2), y: r4(c[1] - h * s / 2), w: r4(w * s), h: r4(h * s) });
        }
        break;
      }
      default: break;
    }
    return q;
  }

  function transformPort(p, m) {
    const q = Object.assign({}, p);
    const a = ap(m, p.x, p.y);
    q.x = a[0]; q.y = a[1];
    if (p.dir && p.dir !== 'any') {
      const v = G.dirVector(p.dir);
      q.dir = G.vectorDir(m[0] * v.x + m[2] * v.y, m[1] * v.x + m[3] * v.y);
    }
    return q;
  }

  /** Geometric bbox of one primitive (local units, no stroke). */
  function shapeBBox(p) {
    if (!p) return null;
    const q = Object.assign({}, p, { stroke: 'none' });
    delete q.when;
    if (q.t === 'text' && !q.bind && !String(q.text || '').length) q.text = '(empty)';
    return SY.contentBBox({ shapes: [q] }, {});
  }
  function shapesBBox(list) {
    let b = null;
    for (const p of list) { const x = shapeBBox(p); if (x) b = G.unionBox(b, x); }
    return b;
  }

  /** Points that other drawing snaps to. */
  function shapeVertices(p) {
    const n = v => +v || 0;
    switch (p.t) {
      case 'line': return [[n(p.x1), n(p.y1)], [n(p.x2), n(p.y2)], [(n(p.x1) + n(p.x2)) / 2, (n(p.y1) + n(p.y2)) / 2]];
      case 'polyline': case 'polygon': return (p.pts || []).map(q => [n(q[0]), n(q[1])]);
      case 'rect': case 'image': {
        const x = n(p.x), y = n(p.y), w = n(p.w), h = n(p.h);
        return [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x + w / 2, y + h / 2], [x + w / 2, y], [x + w / 2, y + h], [x, y + h / 2], [x + w, y + h / 2]];
      }
      case 'circle': case 'ellipse': {
        const cx = n(p.cx), cy = n(p.cy), rx = p.t === 'circle' ? n(p.r) : n(p.rx), ry = p.t === 'circle' ? n(p.r) : n(p.ry);
        return [[cx, cy], [cx - rx, cy], [cx + rx, cy], [cx, cy - ry], [cx, cy + ry]];
      }
      case 'arc': {
        const cx = n(p.cx), cy = n(p.cy), r = n(p.r);
        const at = a => [cx + r * Math.cos(a * Math.PI / 180), cy + r * Math.sin(a * Math.PI / 180)];
        return [[cx, cy], at(n(p.a0)), at(n(p.a1))];
      }
      case 'text': return [[n(p.x), n(p.y)]];
      case 'path': {
        const out = [];
        try {
          let cx = 0, cy = 0;
          for (const c of PID.Geom.parsePath ? PID.Geom.parsePath(p.d) : []) {
            const a = c.args;
            if (c.cmd === 'H') cx = a[0]; else if (c.cmd === 'V') cy = a[0];
            else if (a.length >= 2) { cx = a[a.length - 2]; cy = a[a.length - 1]; } else continue;
            out.push([cx, cy]);
          }
        } catch (e) { /* ignore malformed path data */ }
        return out;
      }
      default: return [];
    }
  }

  /* ================================================================================================================
   * Working definition helpers
   * ============================================================================================================== */

  function stdKeysFor(def) {
    const keys = new Set();
    for (const flag in STD_KEYS) if (def && def[flag]) STD_KEYS[flag].forEach(k => keys.add(k));
    return keys;
  }

  /** Copy of a definition prepared for editing: ids on shapes/ports, standard fields stripped, legend cleared when
   *  it only repeats the name. */
  function workingCopy(src) {
    const d = PID.clone(src || {}) || {};
    const std = stdKeysFor(d);
    const w = {
      id: d.id || '', name: d.name || '', category: d.category || MY, keywords: Array.isArray(d.keywords) ? d.keywords.slice() : [],
      description: d.description || '', tagPrefix: d.tagPrefix || '', showTag: d.showTag !== undefined ? !!d.showTag : !!d.tagPrefix,
      labelPos: d.labelPos || 'bottom', legend: d.legend && d.legend !== d.name ? d.legend : '',
      inline: !!d.inline, equipment: !!d.equipment, instrument: !!d.instrument,
      w: +d.w > 0 ? +d.w : 40, h: +d.h > 0 ? +d.h : 40,
      fields: (Array.isArray(d.fields) ? d.fields : []).filter(f => f && f.key && !std.has(f.key)).map(f => PID.clone(f)),
      defaults: d.defaults && typeof d.defaults === 'object' ? PID.clone(d.defaults) : {},
      ports: (Array.isArray(d.ports) ? d.ports : []).filter(Boolean).map(p => ({ id: String(p.id || ''), x: +p.x || 0, y: +p.y || 0, dir: p.dir || 'any', kind: p.kind || 'process' })),
      shapes: (Array.isArray(d.shapes) ? d.shapes : []).filter(s => s && s.t).map(s => PID.clone(s)),
    };
    if (d.author) w.author = d.author;
    if (d.base) w.base = d.base;
    if (d.createdAt) w.createdAt = d.createdAt;
    ensureIds(w);
    return w;
  }
  function ensureIds(def) {
    for (const s of def.shapes) if (!s.__id) Object.defineProperty(s, '__id', { value: PID.uid('s'), enumerable: true, writable: true, configurable: true });
    for (const p of def.ports) if (!p.__id) p.__id = PID.uid('pt');
  }
  function stripIds(o) {
    if (Array.isArray(o)) return o.map(stripIds);
    if (o && typeof o === 'object') {
      const out = {};
      for (const k in o) if (k !== '__id') out[k] = stripIds(o[k]);
      return out;
    }
    return o;
  }
  function roundDeep(o) {
    if (typeof o === 'number') return isFinite(o) ? r4(o) : 0;
    if (Array.isArray(o)) return o.map(roundDeep);
    if (o && typeof o === 'object') { const out = {}; for (const k in o) out[k] = roundDeep(o[k]); return out; }
    return o;
  }

  /** The definition to register: schema-clean (no editor ids), numbers rounded, empty optional keys dropped. */
  function buildDef(w, id) {
    const shapes = roundDeep(stripIds(w.shapes)).map(s => {
      for (const k of ['stroke', 'fill', 'dash', 'when', 'opacity', 'bind']) if (s[k] === '' || s[k] === undefined || s[k] === null) delete s[k];
      if (s.sw === '' || s.sw === null || s.sw === undefined) delete s.sw;
      return s;
    });
    const def = {
      id, name: String(w.name || '').trim(), category: w.category || MY,
      keywords: (w.keywords || []).map(k => String(k).trim()).filter(Boolean),
      w: r4(w.w), h: r4(w.h),
      ports: w.ports.map(p => ({ id: String(p.id).trim(), x: r4(p.x), y: r4(p.y), dir: p.dir || 'any', kind: p.kind || 'process' })),
      shapes,
      fields: w.fields.map(f => {
        const o = { key: String(f.key).trim(), label: f.label || f.key, type: f.type || 'text' };
        if (f.default !== undefined && f.default !== '') o.default = f.type === 'number' ? +f.default : f.type === 'checkbox' ? !!f.default : f.default;
        else o.default = f.type === 'checkbox' ? false : '';
        if (f.type === 'select') o.options = PID.clone(f.options || []);
        return o;
      }),
      tagPrefix: String(w.tagPrefix || '').trim(), showTag: !!w.showTag, labelPos: w.labelPos || 'bottom',
      custom: true,
    };
    if (w.inline) def.inline = true;
    if (w.equipment) def.equipment = true;
    if (w.instrument) def.instrument = true;
    if (w.legend && w.legend.trim()) def.legend = w.legend.trim();
    if (w.description && w.description.trim()) def.description = w.description.trim();
    if (w.defaults && Object.keys(w.defaults).length) def.defaults = PID.clone(w.defaults);
    if (w.author) def.author = w.author;
    if (w.base) def.base = w.base;               // built-in symbol it was copied from (3D model)
    return def;
  }

  function uniquePortId(def, base) {
    const ids = new Set(def.ports.map(p => p.id));
    if (base && !ids.has(base)) return base;
    if (!base) {
      if (!ids.has('in')) return 'in';
      if (!ids.has('out')) return 'out';
      base = 'p';
    }
    for (let i = 2; ; i++) if (!ids.has(base + i)) return base + i;
  }

  const offOK = v => Math.abs(v / 10 - Math.round(v / 10)) < 1e-6;

  /** [{level:'error'|'warn', msg, fix?:{label, run}}] for the working definition. */
  function problems(w) {
    const out = [];
    const E = (msg, fix) => out.push({ level: 'error', msg, fix });
    const W = (msg, fix) => out.push({ level: 'warn', msg, fix });
    if (!String(w.name || '').trim()) E('Give the component a name.');
    if (!w.shapes.length) E('Draw at least one shape.');
    const ids = new Set();
    let offGrid = 0;
    w.ports.forEach((p, i) => {
      const id = String(p.id || '').trim();
      if (!id) E(`Port ${i + 1} has no id.`);
      else if (ids.has(id)) E(`Port id “${id}” is used twice.`);
      ids.add(id);
      if (!offOK(p.x - w.w / 2) || !offOK(p.y - w.h / 2)) offGrid++;
    });
    if (offGrid) W(`${offGrid} port${offGrid > 1 ? 's are' : ' is'} not on the 10-unit grid from the box centre, so pipes will not meet ${offGrid > 1 ? 'them' : 'it'} on the sheet grid.`, { label: 'Snap ports to grid', run: snapPortsToGrid });
    if (!offOK(w.w) || !offOK(w.h)) W(`Box ${fmt(w.w)} × ${fmt(w.h)}: multiples of 10 are recommended.`);
    if (w.inline) {
      const a = w.ports[0], b = w.ports[1];
      if (!a || !b) E('An inline component needs two ports: in (W) and out (E).', { label: 'Add in/out ports', run: fixInlinePorts });
      else if (a.dir !== 'W' || b.dir !== 'E' || Math.abs(a.y - b.y) > 1e-6) E('Inline: the first port must face W and the second E, at the same height.', { label: 'Fix inline ports', run: fixInlinePorts });
    }
    const keys = new Set();
    const std = stdKeysFor(w);
    w.fields.forEach((f, i) => {
      const k = String(f.key || '').trim();
      if (!k) E(`Custom field ${i + 1} has no key.`);
      else if (!/^[A-Za-z_][\w-]*$/.test(k)) E(`Field key “${k}” may only contain letters, digits, _ and -.`);
      else if (keys.has(k) || std.has(k)) E(`Field key “${k}” is used twice.`);
      keys.add(k);
    });
    const cb = SY.contentBBox({ shapes: stripIds(w.shapes).map(s => Object.assign({}, s, { when: undefined })) }, {});
    if (cb && (cb.x < -1 || cb.y < -1 || cb.x + cb.w > w.w + 1 || cb.y + cb.h > w.h + 1)) W('Some shapes extend outside the symbol box.', { label: 'Fit box to content', run: fitBoxToContent });
    const big = w.shapes.filter(s => s.t === 'image' && String(s.href || '').length > IMG_WARN * 1.37).length;
    if (big) W(`${big} embedded image${big > 1 ? 's are' : ' is'} larger than 300 KB; every project using it stores a copy.`);
    if (w.instrument && !w.shapes.some(s => s.t === 'text' && (s.bind === 'fn' || s.bind === 'loop' || s.bind === 'tag'))) W('Instrument bubbles normally show the function letters and loop number: add texts bound to fn and loop.');
    return out;
  }

  /* ================================================================================================================
   * Session: open / close / undo
   * ============================================================================================================== */

  function open(defOrNull, opts = {}) {
    if (S) {
      try { S.root.focus(); } catch (e) { /* ignore */ }
      UI.toast('The Component Designer is already open.', { type: 'info' });
      return S.promise;
    }
    let src = defOrNull;
    if (typeof src === 'string') src = SY.get(src) || null;
    let mode = opts.mode || (src ? (src.custom ? 'edit' : 'copy') : 'new');
    if (mode === 'edit' && (!src || !src.custom)) mode = src ? 'copy' : 'new';

    let resolve;
    const promise = new Promise(r => { resolve = r; });
    S = createSession(mode, resolve, promise);
    buildUI();
    if (mode === 'new' && !src) {
      loadDef(workingCopy({ w: 40, h: 40, category: MY }), 'new');
      showStart(true);
    } else {
      startFrom(src, mode);
    }
    // lets the shell refresh command states (tools.designer is disabled while open)
    if (PID.bus) PID.bus.emit('designer:open', { mode });
    return promise;
  }

  function createSession(mode, resolve, promise) {
    return {
      mode, resolve, promise, origId: null, origDef: null,
      def: workingCopy({}), sel: [], tool: 'select', view: { tx: 0, ty: 0, zoom: 8 },
      snap: { on: true, size: 5 }, wire: wirePref(), undo: [], redo: [], pending: null, clean: '',
      op: null, hover: null, space: false, snapMark: null, draft: null, cursor: null,
      polyOpts: { regular: false, sides: 6 },
      tab: 'shape', inspKey: '', syncs: [], previewKey: '', raf: 0, offs: [],
    };
  }

  /** Begin editing from an existing symbol def in 'edit' or 'copy' mode. */
  function startFrom(src, mode) {
    const w = workingCopy(src);
    const base = SY.baseOf(src);
    if (base && base.id !== w.id) w.base = base.id;
    if (mode === 'edit') {
      S.origId = src.id;
      S.origDef = src;
      w.id = src.id;
    } else {
      w.id = '';
      w.name = `Copy of ${src.name || src.id}`;
      w.category = src.custom ? (src.category || MY) : MY;
      delete w.createdAt;
      S.origDef = src;
    }
    S.mode = mode;
    loadDef(w, mode);
  }

  function loadDef(w, mode) {
    S.def = w;
    // render() leaves the name field alone while it has focus (the dialog may autofocus it), so set it here
    if (S.ui && S.ui.name) S.ui.name.value = w.name || '';
    S.sel = [];
    S.undo = []; S.redo = [];
    S.clean = mode === 'copy' ? '' : defJSON(); // a copy is unsaved work from the start
    updateModeBadge();
    S.inspKey = '';
    requestAnimationFrame(() => { fitView(); render(); });
    render();
  }

  const defJSON = () => JSON.stringify(S.def);
  const isDirty = () => !!S && defJSON() !== S.clean;

  function begin() { if (!S.pending) S.pending = { json: defJSON(), sel: S.sel.slice() }; }
  function end(label) {
    const p = S.pending;
    S.pending = null;
    if (!p) return false;
    if (defJSON() === p.json) { render(); return false; }
    S.undo.push({ json: p.json, sel: p.sel, label: label || 'Edit' });
    if (S.undo.length > 300) S.undo.shift();
    S.redo = [];
    render();
    return true;
  }
  function change(label, fn) { begin(); try { fn(); } finally { end(label); } }
  function cancelPending() {
    if (!S.pending) return;
    S.def = JSON.parse(S.pending.json);
    ensureIds(S.def);
    S.sel = S.pending.sel.slice();
    S.pending = null;
    render();
  }

  function undo() {
    if (!S || S.op) return;
    const e = S.undo.pop();
    if (!e) return;
    S.redo.push({ json: defJSON(), sel: S.sel.slice(), label: e.label });
    S.def = JSON.parse(e.json); ensureIds(S.def);
    S.sel = e.sel.filter(exists);
    setHint(`Undo: ${e.label}`);
    S.inspKey = '';
    render();
  }
  function redo() {
    if (!S || S.op) return;
    const e = S.redo.pop();
    if (!e) return;
    S.undo.push({ json: defJSON(), sel: S.sel.slice(), label: e.label });
    S.def = JSON.parse(e.json); ensureIds(S.def);
    S.sel = e.sel.filter(exists);
    setHint(`Redo: ${e.label}`);
    S.inspKey = '';
    render();
  }

  async function requestClose() {
    if (!S) return;
    if (S.op) cancelOp();
    if (isDirty()) {
      const ok = await UI.confirm('Your changes to this component have not been saved.', { title: 'Discard changes?', okLabel: 'Discard', danger: true });
      if (!ok || !S) { focusCanvas(); return; }
    }
    finish(null);
  }

  function finish(result) {
    if (!S) return;
    const s = S;
    if (s.dragCleanup) { try { s.dragCleanup(); } catch (e) { /* ignore */ } }
    S = null;
    s.offs.forEach(f => { try { f(); } catch (e) { /* ignore */ } });
    if (s.raf) cancelAnimationFrame(s.raf);
    try { s.modal.forceClose('done'); } catch (e) { /* ignore */ }
    try { s.resolve(result); } catch (e) { /* ignore */ }
    if (PID.bus) PID.bus.emit('designer:close', { symbolId: result && result.id ? result.id : null });
  }

  /* ================================================================================================================
   * UI construction
   * ============================================================================================================== */

  function iconBtn(name, tip, onClick, extra = {}) {
    return el('button', Object.assign({ type: 'button', class: 'icon-btn', 'data-tip': tip, 'aria-label': tip, html: icon(name, 16), onClick }, extra));
  }

  function buildUI() {
    const ui = S.ui = {};
    // top bar
    ui.name = el('input', { class: 'input dz-name', type: 'text', placeholder: 'Component name', spellcheck: 'false', 'aria-label': 'Component name' });
    ui.name.addEventListener('change', () => change('Rename', () => { S.def.name = ui.name.value; }));
    ui.badge = el('span', { class: 'badge dz-mode' });
    ui.undo = iconBtn('undo', 'Undo (Ctrl+Z)', () => undo());
    ui.redo = iconBtn('redo', 'Redo (Ctrl+Y)', () => redo());
    ui.zoomPct = el('button', { type: 'button', class: 'btn btn-sm btn-ghost dz-zoom-pct', 'data-tip': 'Fit (0) · 100 % = sheet scale (1)', onClick: () => fitView() }, '100%');
    ui.wireBtn = iconBtn('d-outline', 'Thin-line view: draw every stroke 1 px (W)', () => toggleWire());
    ui.snapBtn = iconBtn('magnet', 'Snap to grid & points (Alt = off while dragging)', () => { S.snap.on = !S.snap.on; render(); });
    ui.snapSize = el('select', { class: 'select input-sm dz-snap-size', 'aria-label': 'Snap size', 'data-tip': 'Snap step' },
      ...SNAP_SIZES.map(v => el('option', { value: String(v) }, String(v))));
    ui.snapSize.addEventListener('change', () => { S.snap.size = +ui.snapSize.value || 5; render(); focusCanvas(); });
    ui.saveNew = el('button', { type: 'button', class: 'btn', onClick: () => save(true), 'data-tip': 'Save under a new id' }, 'Save as new');
    ui.save = el('button', { type: 'button', class: 'btn btn-primary', onClick: () => save(false), 'data-tip': 'Save to library (Ctrl+S)' },
      el('span', { class: 'btn-icon', html: icon('check', 14) }), 'Save to library');
    const cancel = el('button', { type: 'button', class: 'btn btn-ghost', onClick: () => requestClose() }, 'Cancel');

    const top = el('div', { class: 'dz-top' },
      el('div', { class: 'dz-title' }, el('span', { class: 'dz-title-icon', html: icon('pen-tool', 16) }), el('span', null, 'Component Designer')),
      el('div', { class: 'dz-namebox' }, ui.name, ui.badge),
      el('div', { class: 'spacer' }),
      el('div', { class: 'dz-group' }, ui.undo, ui.redo),
      el('div', { class: 'dz-group' },
        iconBtn('zoom-out', 'Zoom out (−)', () => zoomBy(1 / 1.25)), ui.zoomPct, iconBtn('zoom-in', 'Zoom in (+)', () => zoomBy(1.25)),
        iconBtn('fit', 'Fit to window (0)', () => fitView())),
      el('div', { class: 'dz-group' }, ui.wireBtn, ui.snapBtn, ui.snapSize),
      el('div', { class: 'dz-actions' }, cancel, ui.saveNew, ui.save));

    // tool rail
    ui.tools = {};
    const rail = el('div', { class: 'dz-rail', role: 'toolbar', 'aria-label': 'Drawing tools', 'aria-orientation': 'vertical' });
    TOOLS.forEach((t, i) => {
      const b = el('button', { type: 'button', class: 'icon-btn dz-tool', 'data-tip': `${t.label} (${t.key})`, 'data-tip-pos': 'right', 'aria-label': t.label, html: icon(t.id === 'circle' ? 'circle' : t.icon, 18), onClick: () => setTool(t.id) });
      ui.tools[t.id] = b;
      rail.appendChild(b);
      if (i === 0 || i === 8) rail.appendChild(el('div', { class: 'dz-rail-sep' }));
    });
    rail.appendChild(el('div', { class: 'dz-rail-sep' }));
    rail.appendChild(iconBtn('image', 'Import image (PNG/JPG/SVG)', () => importImage(), { class: 'icon-btn dz-tool', 'data-tip-pos': 'right' }));
    rail.appendChild(iconBtn('d-svg', 'Import SVG drawing as shapes', () => importSVGFile(), { class: 'icon-btn dz-tool', 'data-tip-pos': 'right' }));
    rail.appendChild(el('div', { class: 'grow' }));
    rail.appendChild(iconBtn('rotate-cw', 'Rotate 90° (Shift+R) — whole symbol when nothing is selected', () => rotateSel(90), { class: 'icon-btn dz-tool', 'data-tip-pos': 'right' }));
    rail.appendChild(iconBtn('flip-h', 'Flip horizontal (Shift+H)', () => flipSel('h'), { class: 'icon-btn dz-tool', 'data-tip-pos': 'right' }));
    rail.appendChild(iconBtn('flip-v', 'Flip vertical (Shift+V)', () => flipSel('v'), { class: 'icon-btn dz-tool', 'data-tip-pos': 'right' }));
    rail.appendChild(iconBtn('trash', 'Delete (Del)', () => deleteSel(), { class: 'icon-btn dz-tool danger', 'data-tip-pos': 'right' }));

    // canvas
    buildCanvas();
    ui.status = el('div', { class: 'dz-status' });
    ui.statusHint = el('span', { class: 'dz-status-hint truncate' });
    ui.statusPos = el('span', { class: 'dz-status-pos mono' });
    ui.statusSel = el('span', { class: 'dz-status-sel' });
    ui.status.append(ui.statusHint, el('span', { class: 'spacer' }), ui.statusSel, ui.statusPos);
    ui.start = el('div', { class: 'dz-start', hidden: true });
    const center = el('div', { class: 'dz-center' }, S.host, ui.status, ui.start);

    // inspector
    ui.tabs = {};
    ui.panes = {};
    const tabs = el('div', { class: 'tabs dz-tabs', role: 'tablist' });
    [['shape', 'Shape'], ['symbol', 'Symbol'], ['preview', 'Preview']].forEach(([k, label]) => {
      const t = el('button', { type: 'button', class: 'tab', role: 'tab', 'data-tab': k, onClick: () => setTab(k) }, label);
      ui.tabs[k] = t;
      tabs.appendChild(t);
      ui.panes[k] = el('div', { class: 'dz-pane', role: 'tabpanel', hidden: true });
    });
    ui.symBadge = el('span', { class: 'badge badge-danger dz-tab-badge', hidden: true });
    ui.tabs.symbol.appendChild(ui.symBadge);
    const insp = el('div', { class: 'dz-insp' }, tabs, ui.panes.shape, ui.panes.symbol, ui.panes.preview);

    const main = el('div', { class: 'dz-main' }, rail, center, insp);
    const body = el('div', { class: 'dz-shell' }, top, main);

    const modal = UI.modal({ title: 'Component Designer', body, width: '96vw', className: 'dz-modal', closeOnBackdrop: false });
    S.modal = modal;
    S.root = modal.el;
    // keep the stock close paths (Escape on the backdrop, UI.closeAllModals) behind the dirty check
    const rawClose = modal.close;
    modal.forceClose = rawClose;
    modal.close = reason => { if (reason === 'closeAll' || reason === 'done') { if (S) finish(null); else rawClose(reason); } else requestClose(); };

    S.root.addEventListener('keydown', onKeyDown);
    S.root.addEventListener('keyup', onKeyUp);
    const winKey = e => {
      if (!S || UI.topModal() !== S.modal || S.root.contains(e.target)) return;
      if (UI.isMenuOpen && UI.isMenuOpen()) return;
      onKeyDown(e);
    };
    window.addEventListener('keydown', winKey, true);
    S.offs.push(() => window.removeEventListener('keydown', winKey, true));
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (S && !S.fitted) fitView(); else render(); }) : null;
    if (ro) { ro.observe(S.host); S.offs.push(() => ro.disconnect()); }
    const onWinBlur = () => { if (S) { S.space = false; updateCursor(); } };
    window.addEventListener('blur', onWinBlur);
    S.offs.push(() => window.removeEventListener('blur', onWinBlur));

    ui.snapSize.value = String(S.snap.size);
    setTab('shape');
    setTool('select');
    setTimeout(() => focusCanvas(), 30);
  }

  function updateModeBadge() {
    if (!S || !S.ui) return;
    const b = S.ui.badge;
    const m = S.mode;
    b.textContent = m === 'edit' ? 'Editing' : m === 'copy' ? 'Copy' : 'New';
    b.className = 'badge dz-mode ' + (m === 'edit' ? 'badge-accent' : m === 'copy' ? 'badge-warn' : 'badge-success');
    b.setAttribute('data-tip', m === 'edit' ? `Saving updates ${S.origId} in place` : m === 'copy' ? `Copy of ${(S.origDef && S.origDef.name) || ''}` : 'A new component');
    S.ui.saveNew.hidden = m !== 'edit';
  }

  function focusCanvas() {
    if (!S) return;
    try { S.host.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  function setTab(k) {
    S.tab = k;
    for (const t in S.ui.tabs) {
      const on = t === k;
      S.ui.tabs[t].classList.toggle('active', on);
      S.ui.tabs[t].setAttribute('aria-selected', on ? 'true' : 'false');
      S.ui.panes[t].hidden = !on;
    }
    S.inspKey = '';
    S.previewKey = '';
    refreshInspector();
  }

  function setTool(id) {
    if (!S) return;
    if (S.op) cancelOp();
    S.draft = null;
    S.tool = id;
    for (const k in S.ui.tools) {
      S.ui.tools[k].classList.toggle('active', k === id);
      S.ui.tools[k].setAttribute('aria-pressed', k === id ? 'true' : 'false');
    }
    const t = TOOLS.find(x => x.id === id);
    setHint(t ? t.hint : '');
    updateCursor();
    S.inspKey = '';
    render();
  }

  function wirePref() {
    try { const v = localStorage.getItem('pid.designer.wire'); return v === null ? true : v === '1'; } catch (e) { return true; }
  }
  function toggleWire() {
    S.wire = !S.wire;
    try { localStorage.setItem('pid.designer.wire', S.wire ? '1' : '0'); } catch (e) { /* ignore */ }
    setHint(S.wire ? 'Thin-line view: strokes drawn 1 px. Press W for true line weights.' : 'True line weights (as on the sheet).');
    render();
  }

  function setHint(text) { if (S && S.ui) S.ui.statusHint.textContent = text || ''; }

  /* ================================================================================================================
   * Canvas
   * ============================================================================================================== */

  function buildCanvas() {
    const sv = PID.svg;
    const gid = PID.uid('dz');
    S.ids = { minor: gid + '-minor', major: gid + '-major' };
    const defs = sv('defs', {}, [
      sv('pattern', { id: S.ids.minor, patternUnits: 'userSpaceOnUse', width: 5, height: 5 }, [sv('path', { d: 'M5 0H0V5', class: 'dz-grid-minor', fill: 'none' })]),
      sv('pattern', { id: S.ids.major, patternUnits: 'userSpaceOnUse', width: 10, height: 10 }, [sv('path', { d: 'M10 0H0V10', class: 'dz-grid-major', fill: 'none' })]),
    ]);
    const L = S.layers = {};
    const g = name => (L[name] = sv('g', { class: 'dz-l-' + name }));
    S.vp = sv('g', { class: 'dz-vp' }, [g('paper'), g('grid'), g('content'), g('hit'), g('shade'), g('frame'), g('sel'), g('ports'), g('handles'), g('draft'), g('snap')]);
    S.svg = sv('svg', { class: 'dz-svg', xmlns: PID.svgNS }, [defs, S.vp]);
    S.host = el('div', { class: 'dz-canvas', tabindex: '0', 'aria-label': 'Symbol drawing canvas' });
    S.host.appendChild(S.svg);
    S.host.addEventListener('mousedown', onMouseDown);
    S.host.addEventListener('mousemove', onHoverMove);
    S.host.addEventListener('mouseleave', () => { if (S && !S.op) { S.hover = null; S.cursor = null; S.snapMark = null; render(); } });
    S.host.addEventListener('dblclick', onDblClick);
    S.host.addEventListener('wheel', onWheel, { passive: false });
    S.host.addEventListener('contextmenu', onContextMenu);
  }

  const px = n => n / S.view.zoom;
  function screenToLocal(cx, cy) {
    const r = S.svg.getBoundingClientRect();
    return { x: (cx - r.left - S.view.tx) / S.view.zoom, y: (cy - r.top - S.view.ty) / S.view.zoom };
  }

  function zoomAt(z, sx, sy) {
    z = PID.clamp(z, ZMIN, ZMAX);
    const v = S.view;
    const wx = (sx - v.tx) / v.zoom, wy = (sy - v.ty) / v.zoom;
    v.zoom = z;
    v.tx = sx - wx * z; v.ty = sy - wy * z;
    render();
  }
  function zoomBy(f) {
    const r = S.svg.getBoundingClientRect();
    zoomAt(S.view.zoom * f, r.width / 2, r.height / 2);
  }
  function zoomTo100() {
    const r = S.svg.getBoundingClientRect();
    S.view.zoom = 1;
    S.view.tx = r.width / 2 - S.def.w / 2;
    S.view.ty = r.height / 2 - S.def.h / 2;
    render();
  }
  function fitView() {
    if (!S) return;
    const r = S.svg.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return;
    let b = { x: 0, y: 0, w: S.def.w, h: S.def.h };
    const cb = shapesBBox(S.def.shapes);
    if (cb) b = G.unionBox(b, cb);
    for (const p of S.def.ports) b = G.unionBox(b, { x: p.x, y: p.y, w: 0, h: 0 });
    const z = PID.clamp(Math.min(r.width * 0.6 / Math.max(b.w, 1), r.height * 0.62 / Math.max(b.h, 1)), ZMIN, 14);
    S.fitted = true;
    S.view.zoom = z;
    S.view.tx = r.width / 2 - (b.x + b.w / 2) * z;
    S.view.ty = r.height / 2 - (b.y + b.h / 2) * z;
    render();
  }

  /** Schedule a redraw of canvas + inspector (coalesced to one per frame). */
  function render() {
    if (!S || S.raf) return;
    S.raf = requestAnimationFrame(() => { if (!S) return; S.raf = 0; renderNow(); });
  }

  function renderNow() {
    if (!S) return;
    const v = S.view;
    S.vp.setAttribute('transform', `matrix(${v.zoom},0,0,${v.zoom},${v.tx},${v.ty})`);
    renderPaper();
    renderContent();
    renderOverlay();
    // chrome
    S.ui.undo.disabled = !S.undo.length;
    S.ui.redo.disabled = !S.redo.length;
    S.ui.zoomPct.textContent = `${Math.round(v.zoom * 100)}%`;
    S.ui.snapBtn.classList.toggle('active', S.snap.on);
    S.ui.wireBtn.classList.toggle('active', S.wire);
    S.ui.wireBtn.setAttribute('aria-pressed', S.wire ? 'true' : 'false');
    S.host.classList.toggle('dz-wire', S.wire);
    S.ui.snapBtn.setAttribute('aria-pressed', S.snap.on ? 'true' : 'false');
    if (document.activeElement !== S.ui.name) S.ui.name.value = S.def.name || '';
    const errs = problems(S.def).filter(p => p.level === 'error').length;
    S.ui.symBadge.hidden = !errs;
    S.ui.symBadge.textContent = String(errs);
    S.ui.symBadge.setAttribute('title', `${errs} problem${errs === 1 ? '' : 's'} to fix before saving`);
    S.root.classList.toggle('dz-dirty', isDirty());
    const ns = S.sel.length;
    S.ui.statusSel.textContent = ns ? `${ns} selected` : `${S.def.shapes.length} shape${S.def.shapes.length === 1 ? '' : 's'} · ${S.def.ports.length} port${S.def.ports.length === 1 ? '' : 's'}`;
    if (S.cursor) {
      const c = S.cursor;
      S.ui.statusPos.textContent = `x ${fmt(c.x, 2)}  y ${fmt(c.y, 2)}   ⌖ ${fmt(c.x - S.def.w / 2, 2)}, ${fmt(c.y - S.def.h / 2, 2)}`;
    } else S.ui.statusPos.textContent = `${fmt(S.def.w)} × ${fmt(S.def.h)}`;
    refreshInspector();
  }

  function visibleRect() {
    const r = S.svg.getBoundingClientRect();
    const a = { x: -S.view.tx / S.view.zoom, y: -S.view.ty / S.view.zoom };
    return { x: a.x, y: a.y, w: r.width / S.view.zoom, h: r.height / S.view.zoom };
  }

  function renderPaper() {
    const sv = PID.svg, L = S.layers, w = S.def.w, h = S.def.h, z = S.view.zoom;
    const vr = G.expandBox(visibleRect(), 20 / z);
    L.paper.textContent = '';
    L.paper.appendChild(sv('rect', { x: vr.x, y: vr.y, width: vr.w, height: vr.h, class: 'dz-sheet' }));
    L.paper.appendChild(sv('rect', { x: 0, y: 0, width: w, height: h, class: 'dz-paper' }));
    // grid aligned to the box centre (port offsets are measured from there)
    L.grid.textContent = '';
    const ox = ((w / 2) % 10 + 10) % 10, oy = ((h / 2) % 10 + 10) % 10;
    const minor = S.svg.querySelector('#' + CSS.escape(S.ids.minor)), major = S.svg.querySelector('#' + CSS.escape(S.ids.major));
    for (const pat of [minor, major]) {
      pat.setAttribute('x', fmt(ox % (pat === minor ? 5 : 10), 4));
      pat.setAttribute('y', fmt(oy % (pat === minor ? 5 : 10), 4));
      pat.firstChild.setAttribute('stroke-width', fmt(1 / z, 5));
    }
    if (5 * z >= 7) L.grid.appendChild(sv('rect', { x: vr.x, y: vr.y, width: vr.w, height: vr.h, fill: `url(#${S.ids.minor})`, class: 'dz-grid' }));
    if (10 * z >= 6) L.grid.appendChild(sv('rect', { x: vr.x, y: vr.y, width: vr.w, height: vr.h, fill: `url(#${S.ids.major})`, class: 'dz-grid' }));
    // shade outside the box
    L.shade.textContent = '';
    L.shade.appendChild(sv('path', {
      class: 'dz-shade', 'fill-rule': 'evenodd',
      d: `M${fmt(vr.x)} ${fmt(vr.y)}h${fmt(vr.w)}v${fmt(vr.h)}h${fmt(-vr.w)}Z M0 0V${fmt(h)}H${fmt(w)}V0Z`,
    }));
    // frame, size label, centre cross
    L.frame.textContent = '';
    L.frame.appendChild(sv('rect', { x: 0, y: 0, width: w, height: h, class: 'dz-frame', 'vector-effect': 'non-scaling-stroke' }));
    const c = 7 / z;
    L.frame.appendChild(sv('path', { class: 'dz-centre', 'vector-effect': 'non-scaling-stroke', d: `M${fmt(w / 2 - c, 4)} ${fmt(h / 2, 4)}H${fmt(w / 2 + c, 4)}M${fmt(w / 2, 4)} ${fmt(h / 2 - c, 4)}V${fmt(h / 2 + c, 4)}` }));
    L.frame.appendChild(sv('text', { class: 'dz-size-label', x: 0, y: -6 / z, 'font-size': 11 / z, text: `${fmt(w)} × ${fmt(h)}` }));
  }

  /** Sample instance props for canvas/preview rendering: field defaults plus placeholders for bound texts. */
  function sampleProps(w) {
    const props = SY.mergedProps({ fields: w.fields, defaults: w.defaults }, {});
    for (const s of w.shapes) {
      if (s.t !== 'text' || !s.bind) continue;
      if (s.bind === 'tag') continue;
      const key = s.bind.indexOf('prop:') === 0 ? s.bind.slice(5) : s.bind;
      if (props[key] === undefined || props[key] === null || props[key] === '') props[key] = key === 'fn' ? 'XX' : key === 'loop' ? '101' : key.toUpperCase();
    }
    return props;
  }
  const sampleTag = w => `${String(w.tagPrefix || 'X').trim() || 'X'}-101`;

  /** Shapes as they are drawn on the design canvas: every primitive visible (conditional ones dimmed). */
  function canvasShapes(w, props) {
    return w.shapes.map(p => {
      const q = stripIds(p);
      const vis = q.when === undefined || q.when === '' || SY.evalWhen(q.when, props);
      delete q.when;
      if (!vis) q.opacity = 0.28;
      if (q.t === 'text' && !q.bind && !String(q.text || '').length) { q.text = '(empty)'; q.opacity = 0.4; }
      return q;
    });
  }

  function renderContent() {
    const L = S.layers, w = S.def;
    L.content.textContent = '';
    L.hit.textContent = '';
    const props = sampleProps(w);
    const els = SY.renderInto(L.content, { shapes: canvasShapes(w, props), fields: [] }, { props, tag: sampleTag(w), indexAttr: true });
    S.shapeEls = els;
    const tol = HIT_PX / S.view.zoom;
    els.forEach((e, i) => {
      if (!e) return;
      const p = w.shapes[i];
      const h = e.cloneNode(true);
      h.removeAttribute('stroke-dasharray');
      h.removeAttribute('style');
      h.setAttribute('data-sid', p.__id);
      h.setAttribute('class', 'dz-hit');
      const filled = p.t === 'text' || p.t === 'image' || (p.fill && p.fill !== 'none');
      if (p.t !== 'text' && p.t !== 'image') {
        h.setAttribute('stroke', '#000');
        h.setAttribute('stroke-width', fmt(Math.max(+(p.sw !== undefined && p.sw !== '' ? p.sw : SY.STROKE) || 0, tol * 2), 4));
      }
      h.setAttribute('pointer-events', filled ? 'all' : 'stroke');
      h.setAttribute('opacity', '0');
      L.hit.appendChild(h);
    });
  }

  function renderOverlay() {
    const sv = PID.svg, L = S.layers, z = S.view.zoom, w = S.def;
    L.sel.textContent = ''; L.ports.textContent = ''; L.handles.textContent = ''; L.draft.textContent = ''; L.snap.textContent = '';
    const selShapes = selectedShapes();
    // hover + selection outlines
    const outline = (p, cls) => {
      const i = w.shapes.indexOf(p);
      const src = S.shapeEls && S.shapeEls[i];
      if (src) {
        const o = src.cloneNode(true);
        o.removeAttribute('style'); o.removeAttribute('stroke-dasharray'); o.removeAttribute('opacity');
        o.setAttribute('class', cls);
        o.setAttribute('vector-effect', 'non-scaling-stroke');
        if (p.t === 'text') o.setAttribute('fill', 'currentColor');
        else if (p.t !== 'image') o.setAttribute('fill', 'none');
        L.sel.appendChild(o);
        if (p.t === 'text' || p.t === 'image') {
          const b = shapeBBox(p);
          if (b) L.sel.appendChild(sv('rect', { class: cls + '-box', x: b.x, y: b.y, width: b.w, height: b.h, 'vector-effect': 'non-scaling-stroke' }));
        }
      }
    };
    if (S.hover && S.tool === 'select' && !S.op) {
      const p = shapeById(S.hover);
      if (p && !isSelected(p.__id)) outline(p, 'dz-hover');
    }
    selShapes.forEach(p => outline(p, 'dz-sel'));

    // ports
    const R = 4 / z;
    w.ports.forEach(p => {
      const sel = isSelected(p.__id);
      const g = sv('g', { class: 'dz-port' + (p.kind === 'signal' ? ' signal' : '') + (sel ? ' selected' : ''), 'data-pid': p.__id });
      const v = G.dirVector(p.dir);
      if (p.dir && p.dir !== 'any') {
        const len = 16 / z, hw = 3.5 / z, hl = 6 / z;
        const ex = p.x + v.x * len, ey = p.y + v.y * len;
        g.appendChild(sv('line', { class: 'dz-port-dir', x1: p.x, y1: p.y, x2: ex - v.x * hl * 0.5, y2: ey - v.y * hl * 0.5, 'vector-effect': 'non-scaling-stroke' }));
        const bx = ex - v.x * hl, by = ey - v.y * hl;
        g.appendChild(sv('path', { class: 'dz-port-head', d: `M${fmt(ex, 4)} ${fmt(ey, 4)}L${fmt(bx - v.y * hw, 4)} ${fmt(by + v.x * hw, 4)}L${fmt(bx + v.y * hw, 4)} ${fmt(by - v.x * hw, 4)}Z` }));
      } else {
        g.appendChild(sv('circle', { class: 'dz-port-any', cx: p.x, cy: p.y, r: R * 2.2, 'vector-effect': 'non-scaling-stroke' }));
      }
      g.appendChild(sv('circle', { class: 'dz-port-dot', cx: p.x, cy: p.y, r: sel ? R * 1.3 : R, 'vector-effect': 'non-scaling-stroke' }));
      // label opposite the direction arrow (or below-right for 'any')
      let lx = p.x + 7 / z, ly = p.y - 7 / z, anchor = 'start';
      if (p.dir === 'E') { lx = p.x - 7 / z; anchor = 'end'; }
      else if (p.dir === 'N') { ly = p.y + 14 / z; }
      else if (p.dir === 'S') { ly = p.y - 9 / z; }
      g.appendChild(sv('text', { class: 'dz-port-label', x: lx, y: ly, 'font-size': 10.5 / z, 'text-anchor': anchor, 'stroke-width': 3 / z, text: p.id || '?' }));
      g.appendChild(sv('circle', { class: 'dz-port-hit', cx: p.x, cy: p.y, r: 8 / z, 'data-pid': p.__id }));
      L.ports.appendChild(g);
    });

    // selection box + handles
    if (S.tool === 'select' && (!S.op || S.op.kind === 'resize')) {
      const b = selectionBBox(true);
      if (b && selShapes.length) {
        const pad = 0;
        L.handles.appendChild(sv('rect', { class: 'dz-selbox', x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, 'vector-effect': 'non-scaling-stroke' }));
        const hs = 7 / z;
        const flatW = b.w * z < 2, flatH = b.h * z < 2;
        const H = [['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5]];
        const single = selShapes.length === 1 && !selPorts().length ? selShapes[0] : null;
        const vertexMode = single && (single.t === 'line' || single.t === 'polyline' || single.t === 'polygon');
        if (!vertexMode) {
          for (const [k, fx, fy] of H) {
            if (flatW && flatH) break;
            if (flatW && k !== 'n' && k !== 's') continue;   // vertical sliver: only stretch along y
            if (flatH && k !== 'e' && k !== 'w') continue;   // horizontal sliver: only stretch along x
            L.handles.appendChild(sv('rect', { class: `dz-handle h-${k}`, 'data-handle': k, x: b.x + b.w * fx - hs / 2, y: b.y + b.h * fy - hs / 2, width: hs, height: hs, 'vector-effect': 'non-scaling-stroke' }));
          }
        }
        if (vertexMode) {
          vertexList(single).forEach((pt, i) => {
            L.handles.appendChild(sv('circle', { class: 'dz-vertex', 'data-vertex': String(i), cx: pt[0], cy: pt[1], r: 4.2 / z, 'vector-effect': 'non-scaling-stroke' }));
          });
        }
      }
    }
    // marquee
    if (S.op && S.op.kind === 'marquee' && S.op.rect) {
      const m = S.op.rect;
      L.draft.appendChild(sv('rect', { class: 'dz-marquee', x: m.x, y: m.y, width: m.w, height: m.h, 'vector-effect': 'non-scaling-stroke' }));
    }
    // drawing preview
    if (S.draft) renderDraft();
    // snap mark
    if (S.snapMark) {
      const m = S.snapMark, k = 5 / z;
      L.snap.appendChild(sv('path', { class: 'dz-snapmark ' + m.kind, 'vector-effect': 'non-scaling-stroke', d: m.kind === 'vertex' ? `M${fmt(m.x - k, 4)} ${fmt(m.y - k, 4)}h${fmt(2 * k, 4)}v${fmt(2 * k, 4)}h${fmt(-2 * k, 4)}Z` : `M${fmt(m.x - k, 4)} ${fmt(m.y - k, 4)}L${fmt(m.x + k, 4)} ${fmt(m.y + k, 4)}M${fmt(m.x - k, 4)} ${fmt(m.y + k, 4)}L${fmt(m.x + k, 4)} ${fmt(m.y - k, 4)}` }));
      if (m.guideX !== undefined) L.snap.appendChild(sv('line', { class: 'dz-guide', x1: m.guideX, y1: -1e4, x2: m.guideX, y2: 1e4, 'vector-effect': 'non-scaling-stroke' }));
      if (m.guideY !== undefined) L.snap.appendChild(sv('line', { class: 'dz-guide', x1: -1e4, y1: m.guideY, x2: 1e4, y2: m.guideY, 'vector-effect': 'non-scaling-stroke' }));
    }
  }

  function renderDraft() {
    const sv = PID.svg, L = S.layers, d = S.draft, z = S.view.zoom;
    if (d.shape) {
      const props = sampleProps(S.def);
      SY.renderInto(L.draft, { shapes: [stripIds(d.shape)], fields: [] }, { props, tag: sampleTag(S.def) });
      Array.from(L.draft.children).forEach(c => c.classList.add('dz-draft-shape'));
    }
    if (d.guide) L.draft.appendChild(sv('path', { class: 'dz-draft-guide', d: d.guide, 'vector-effect': 'non-scaling-stroke' }));
    (d.points || []).forEach(p => L.draft.appendChild(sv('circle', { class: 'dz-draft-pt', cx: p[0], cy: p[1], r: 3 / z, 'vector-effect': 'non-scaling-stroke' })));
    if (d.label) L.draft.appendChild(sv('text', { class: 'dz-draft-label', x: d.label.x + 10 / z, y: d.label.y - 10 / z, 'font-size': 11 / z, 'stroke-width': 3 / z, text: d.label.text }));
  }

  /* ================================================================================================================
   * Selection helpers
   * ============================================================================================================== */

  const shapeById = id => S.def.shapes.find(s => s.__id === id) || null;
  const portById = id => S.def.ports.find(p => p.__id === id) || null;
  const exists = id => !!(shapeById(id) || portById(id));
  const isSelected = id => S.sel.indexOf(id) >= 0;
  const selectedShapes = () => S.def.shapes.filter(s => isSelected(s.__id));
  const selPorts = () => S.def.ports.filter(p => isSelected(p.__id));

  function setSel(ids) {
    S.sel = Array.from(new Set(ids)).filter(exists);
    render();
  }

  /** bbox of the selected shapes (plus selected ports when withPorts). */
  function selectionBBox(shapesOnly) {
    let b = shapesBBox(selectedShapes());
    if (!shapesOnly) for (const p of selPorts()) b = G.unionBox(b, { x: p.x, y: p.y, w: 0, h: 0 });
    return b;
  }

  function vertexList(p) {
    if (p.t === 'line') return [[+p.x1 || 0, +p.y1 || 0], [+p.x2 || 0, +p.y2 || 0]];
    return (p.pts || []).map(q => [+q[0] || 0, +q[1] || 0]);
  }
  function setVertex(p, i, x, y) {
    if (p.t === 'line') { if (i === 0) { p.x1 = r4(x); p.y1 = r4(y); } else { p.x2 = r4(x); p.y2 = r4(y); } }
    else if (p.pts && p.pts[i]) p.pts[i] = [r4(x), r4(y)];
  }

  /* ================================================================================================================
   * Snapping
   * ============================================================================================================== */

  /** Snap a local point. opts: {alt, exclude: shapeId, grid: step override, noFeatures}. Sets S.snapMark. */
  function snapPoint(pt, opts = {}) {
    S.snapMark = null;
    if (!S.snap.on || opts.alt) return { x: r4(pt.x), y: r4(pt.y) };
    const tol = SNAP_PX / S.view.zoom;
    const w = S.def.w, h = S.def.h;
    if (!opts.noFeatures) {
      // vertices of other shapes and ports
      let best = null, bd = tol;
      for (const s of S.def.shapes) {
        if (opts.exclude && (s.__id === opts.exclude || (Array.isArray(opts.exclude) && opts.exclude.indexOf(s.__id) >= 0))) continue;
        for (const v of shapeVertices(s)) {
          const d = Math.hypot(v[0] - pt.x, v[1] - pt.y);
          if (d < bd) { bd = d; best = v; }
        }
      }
      for (const p of S.def.ports) {
        const d = Math.hypot(p.x - pt.x, p.y - pt.y);
        if (d < bd) { bd = d; best = [p.x, p.y]; }
      }
      if (best) { S.snapMark = { x: best[0], y: best[1], kind: 'vertex' }; return { x: r4(best[0]), y: r4(best[1]) }; }
    }
    const step = opts.grid || S.snap.size;
    const g = (v, c) => c + Math.round((v - c) / step) * step;
    let x = g(pt.x, w / 2), y = g(pt.y, h / 2);
    let guideX, guideY;
    if (!opts.noFeatures) {
      for (const fx of [0, w / 2, w]) if (Math.abs(pt.x - fx) < tol) { x = fx; guideX = fx; }
      for (const fy of [0, h / 2, h]) if (Math.abs(pt.y - fy) < tol) { y = fy; guideY = fy; }
      if (guideX !== undefined || guideY !== undefined) S.snapMark = { x, y, kind: 'edge', guideX, guideY };
    }
    return { x: r4(x), y: r4(y) };
  }

  /** Constrain b relative to a to multiples of 45°. */
  function constrain45(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return b;
    const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const L = Math.abs(Math.cos(ang)) > 0.1 && Math.abs(Math.sin(ang)) > 0.1 ? Math.max(Math.abs(dx), Math.abs(dy)) * Math.SQRT2 : len;
    return { x: r4(a.x + Math.cos(ang) * L), y: r4(a.y + Math.sin(ang) * L) };
  }

  /* ================================================================================================================
   * Mouse interaction
   * ============================================================================================================== */

  function eventPoint(e) { return screenToLocal(e.clientX, e.clientY); }

  function onMouseDown(e) {
    if (!S) return;
    focusCanvas();
    if (S.ui.start && !S.ui.start.hidden) return;
    UI.closeMenus && UI.closeMenus();
    const pt = eventPoint(e);
    S.cursor = pt;
    if (e.button === 1 || (e.button === 0 && S.space)) { e.preventDefault(); startPan(e); return; }
    if (e.button !== 0) return;
    e.preventDefault();
    if (S.tool === 'select') return selectDown(e, pt);
    return drawDown(e, pt);
  }

  function trackDrag(onMove, onUp) {
    const mm = ev => { if (!S) return cleanup(); S.cursor = eventPoint(ev); onMove(ev); };
    const mu = ev => { cleanup(); if (S) onUp(ev); };
    const cleanup = () => { window.removeEventListener('mousemove', mm, true); window.removeEventListener('mouseup', mu, true); if (S) S.dragCleanup = null; };
    window.addEventListener('mousemove', mm, true);
    window.addEventListener('mouseup', mu, true);
    S.dragCleanup = cleanup;
  }

  function cancelOp() {
    if (!S) return;
    if (S.dragCleanup) S.dragCleanup();
    if (S.op && S.op.kind !== 'pan') cancelPending();
    S.op = null;
    S.draft = null;
    S.snapMark = null;
    updateCursor();
    render();
  }

  function startPan(e) {
    const v = S.view, x0 = e.clientX, y0 = e.clientY, tx = v.tx, ty = v.ty;
    S.op = { kind: 'pan' };
    S.host.classList.add('panning');
    trackDrag(ev => { v.tx = tx + ev.clientX - x0; v.ty = ty + ev.clientY - y0; render(); },
      () => { S.op = null; S.host.classList.remove('panning'); render(); });
  }

  function hitAt(e) {
    const t = e.target;
    if (!t || !t.getAttribute) return {};
    const handle = t.getAttribute('data-handle');
    if (handle) return { handle };
    const vtx = t.getAttribute('data-vertex');
    if (vtx !== null) return { vertex: +vtx };
    const pid = t.getAttribute('data-pid');
    if (pid) return { port: pid };
    const sid = t.getAttribute('data-sid');
    if (sid) return { shape: sid };
    return {};
  }

  function selectDown(e, pt) {
    const hit = hitAt(e);
    if (hit.handle) return startResize(e, pt, hit.handle);
    if (hit.vertex !== undefined) return startVertex(e, pt, hit.vertex);
    const id = hit.port || hit.shape;
    if (id) {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        setSel(isSelected(id) ? S.sel.filter(x => x !== id) : S.sel.concat(id));
        if (!isSelected(id)) return;
      } else if (!isSelected(id)) setSel([id]);
      return startMove(e, pt);
    }
    // empty canvas -> marquee
    const base = e.shiftKey || e.ctrlKey || e.metaKey ? S.sel.slice() : [];
    if (!base.length && S.sel.length) setSel([]);
    S.op = { kind: 'marquee', start: pt, base, rect: null };
    trackDrag(() => {
      const c = S.cursor;
      S.op.rect = { x: Math.min(pt.x, c.x), y: Math.min(pt.y, c.y), w: Math.abs(c.x - pt.x), h: Math.abs(c.y - pt.y) };
      const r = S.op.rect;
      const inside = b => b && b.x >= r.x - 1e-6 && b.y >= r.y - 1e-6 && b.x + b.w <= r.x + r.w + 1e-6 && b.y + b.h <= r.y + r.h + 1e-6;
      const ids = S.def.shapes.filter(s => inside(shapeBBox(s))).map(s => s.__id)
        .concat(S.def.ports.filter(p => inside({ x: p.x, y: p.y, w: 0, h: 0 })).map(p => p.__id));
      S.sel = Array.from(new Set(base.concat(ids)));
      render();
    }, () => { S.op = null; render(); });
  }

  function startMove(e, pt) {
    const shapes = selectedShapes(), ports = selPorts();
    if (!shapes.length && !ports.length) return;
    const orig = new Map(shapes.map(s => [s.__id, PID.clone(s)]));
    const origP = new Map(ports.map(p => [p.__id, Object.assign({}, p)]));
    // reference point: a vertex of the clicked thing (keeps on-grid geometry on the grid)
    const b = selectionBBox(false) || { x: pt.x, y: pt.y, w: 0, h: 0 };
    const ref = ports.length && !shapes.length ? { x: ports[0].x, y: ports[0].y } : { x: b.x, y: b.y };
    const excl = shapes.map(s => s.__id);
    let moved = false;
    begin();
    S.op = { kind: 'move' };
    trackDrag(ev => {
      const c = S.cursor;
      let dx = c.x - pt.x, dy = c.y - pt.y;
      if (!moved && Math.hypot(dx, dy) * S.view.zoom < 3) return;
      moved = true;
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      // ports must stay on the 10-unit grid from the box centre, so selections with ports move in 10s
      const target = snapPoint({ x: ref.x + dx, y: ref.y + dy }, { alt: ev.altKey, exclude: excl, grid: ports.length ? Math.max(10, S.snap.size) : undefined, noFeatures: !!ports.length });
      if (!ev.altKey && S.snap.on) {
        dx = target.x - ref.x; dy = target.y - ref.y;
        if (ev.shiftKey) { if (Math.abs(c.x - pt.x) > Math.abs(c.y - pt.y)) dy = 0; else dx = 0; }
      }
      const m = G.translate(dx, dy);
      S.def.shapes.forEach((s, i) => { const o = orig.get(s.__id); if (o) S.def.shapes[i] = keepId(transformShape(o, m), o.__id); });
      S.def.ports.forEach((p, i) => { const o = origP.get(p.__id); if (o) S.def.ports[i] = Object.assign(transformPort(o, m), { __id: o.__id }); });
      S.draft = { label: { x: c.x, y: c.y, text: `Δ ${fmt(dx, 2)}, ${fmt(dy, 2)}` } };
      render();
    }, () => { S.op = null; S.draft = null; S.snapMark = null; end('Move'); });
  }

  function keepId(q, id) {
    Object.defineProperty(q, '__id', { value: id, enumerable: true, writable: true, configurable: true });
    return q;
  }

  function startResize(e, pt, handle) {
    const shapes = selectedShapes();
    const b = selectionBBox(true);
    if (!b || !shapes.length) return;
    const ports = selPorts();
    const orig = new Map(shapes.map(s => [s.__id, PID.clone(s)]));
    const origP = new Map(ports.map(p => [p.__id, Object.assign({}, p)]));
    const hx = handle.indexOf('w') >= 0 ? 0 : handle.indexOf('e') >= 0 ? 1 : 0.5;
    const hy = handle.indexOf('n') >= 0 ? 0 : handle.indexOf('s') >= 0 ? 1 : 0.5;
    const ax = b.x + b.w * (1 - hx), ay = b.y + b.h * (1 - hy); // anchor = opposite handle
    const excl = shapes.map(s => s.__id);
    begin();
    S.op = { kind: 'resize', handle };
    trackDrag(ev => {
      const c = snapPoint(S.cursor, { alt: ev.altKey, exclude: excl });
      let sx = 1, sy = 1;
      if (hx !== 0.5 && b.w > 1e-9) sx = (c.x - ax) / ((b.x + b.w * hx) - ax);
      if (hy !== 0.5 && b.h > 1e-9) sy = (c.y - ay) / ((b.y + b.h * hy) - ay);
      const corner = hx !== 0.5 && hy !== 0.5;
      if (ev.shiftKey && corner) { const k = Math.max(Math.abs(sx), Math.abs(sy)); sx = Math.sign(sx || 1) * k; sy = Math.sign(sy || 1) * k; }
      const lim = v => (Math.abs(v) < 0.02 ? 0.02 * (Math.sign(v) || 1) : v);
      sx = lim(sx); sy = lim(sy);
      const m = G.multiply(G.translate(ax, ay), G.scale(sx, sy), G.translate(-ax, -ay));
      const ts = corner ? Math.sqrt(Math.abs(sx * sy)) : hx !== 0.5 ? Math.abs(sx) : Math.abs(sy);
      S.def.shapes.forEach((s, i) => { const o = orig.get(s.__id); if (o) S.def.shapes[i] = keepId(transformShape(o, m, { textScale: ts }), o.__id); });
      S.def.ports.forEach((p, i) => { const o = origP.get(p.__id); if (o) S.def.ports[i] = Object.assign(transformPort(o, m), { __id: o.__id }); });
      const nb = selectionBBox(true);
      S.draft = nb ? { label: { x: S.cursor.x, y: S.cursor.y, text: `${fmt(nb.w, 2)} × ${fmt(nb.h, 2)}` } } : null;
      render();
    }, () => { S.op = null; S.draft = null; S.snapMark = null; end('Resize'); });
  }

  function startVertex(e, pt, idx) {
    const p = selectedShapes()[0];
    if (!p) return;
    const id = p.__id;
    const verts = vertexList(p);
    begin();
    S.op = { kind: 'vertex' };
    trackDrag(ev => {
      let c = snapPoint(S.cursor, { alt: ev.altKey, exclude: id });
      const nb = verts[idx > 0 ? idx - 1 : idx + 1];
      if (ev.shiftKey && nb) c = constrain45({ x: nb[0], y: nb[1] }, c);
      const s = shapeById(id);
      if (s) setVertex(s, idx, c.x, c.y);
      render();
    }, () => { S.op = null; S.snapMark = null; end('Edit point'); });
  }

  function onHoverMove(e) {
    if (!S || S.op) return;
    const pt = eventPoint(e);
    S.cursor = pt;
    if (S.tool === 'select') {
      const hit = hitAt(e);
      const h = hit.shape || null;
      S.snapMark = null;
      if (h !== S.hover) S.hover = h;
      S.host.dataset.over = hit.handle ? 'h-' + hit.handle : hit.vertex !== undefined ? 'vertex' : (hit.shape || hit.port) ? 'item' : '';
    } else {
      const sp = snapPoint(pt, { alt: e.altKey });
      if (S.draft && S.draft.update) S.draft.update(sp, e);
    }
    render();
  }

  function onWheel(e) {
    if (!S) return;
    e.preventDefault();
    const r = S.svg.getBoundingClientRect();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(S.view.zoom * Math.exp(-dy * 0.0016), e.clientX - r.left, e.clientY - r.top);
  }

  function onDblClick(e) {
    if (!S) return;
    if (S.draft && S.draft.finish) { S.draft.finish(); return; }
    if (S.tool !== 'select') return;
    const hit = hitAt(e);
    if (hit.shape) {
      const p = shapeById(hit.shape);
      if (p && p.t === 'text') { setSel([p.__id]); focusInspectorField('text'); return; }
      if (p && (p.t === 'polyline' || p.t === 'polygon')) return insertVertexAt(p, eventPoint(e));
    }
  }

  function insertVertexAt(p, pt) {
    const pts = vertexList(p);
    const segs = p.t === 'polygon' ? pts.length : pts.length - 1;
    let best = -1, bd = Infinity, proj = null;
    for (let i = 0; i < segs; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const r = G.distToSegment(pt, { x: a[0], y: a[1] }, { x: b[0], y: b[1] });
      if (r.d < bd) { bd = r.d; best = i; proj = r; }
    }
    if (best < 0 || bd * S.view.zoom > 10) return;
    const sp = snapPoint({ x: proj.x, y: proj.y }, { exclude: p.__id });
    change('Add point', () => { const s = shapeById(p.__id); s.pts.splice(best + 1, 0, [sp.x, sp.y]); });
    setSel([p.__id]);
  }

  function updateCursor() {
    if (!S || !S.host) return;
    S.host.dataset.tool = S.tool;
    S.host.classList.toggle('space', !!S.space);
  }

  /* ---------------------------------------------- drawing tools ----------------------------------------------- */

  function addShape(prim, label) {
    const p = keepId(prim, PID.uid('s'));
    change(label || 'Draw', () => { S.def.shapes.push(p); });
    S.sel = [p.__id];
    S.inspKey = '';
    render();
    return p;
  }

  function drawDown(e, pt0) {
    const alt = e.altKey;
    const pt = snapPoint(pt0, { alt });
    const tool = S.tool;
    switch (tool) {
      case 'line': return dragShape(e, pt, (a, b, ev) => {
        if (ev.shiftKey) b = constrain45(a, b);
        return { shape: { t: 'line', x1: a.x, y1: a.y, x2: b.x, y2: b.y }, label: `${fmt(Math.hypot(b.x - a.x, b.y - a.y), 2)}` };
      }, 'Draw line', true);
      case 'rect': return dragShape(e, pt, (a, b, ev) => {
        let w = b.x - a.x, h = b.y - a.y;
        if (ev.shiftKey) { const k = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * k; h = Math.sign(h || 1) * k; }
        const x = Math.min(a.x, a.x + w), y = Math.min(a.y, a.y + h);
        return { shape: { t: 'rect', x, y, w: r4(Math.abs(w)), h: r4(Math.abs(h)) }, label: `${fmt(Math.abs(w), 2)} × ${fmt(Math.abs(h), 2)}`, ok: Math.abs(w) > 0 && Math.abs(h) > 0 };
      }, 'Draw rectangle');
      case 'ellipse': return dragShape(e, pt, (a, b, ev) => {
        let w = b.x - a.x, h = b.y - a.y;
        if (ev.shiftKey) {
          const k = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * k; h = Math.sign(h || 1) * k;
          return { shape: { t: 'circle', cx: r4(a.x + w / 2), cy: r4(a.y + h / 2), r: r4(k / 2) }, label: `⌀ ${fmt(k, 2)}`, ok: k > 0 };
        }
        return { shape: { t: 'ellipse', cx: r4(a.x + w / 2), cy: r4(a.y + h / 2), rx: r4(Math.abs(w) / 2), ry: r4(Math.abs(h) / 2) }, label: `${fmt(Math.abs(w), 2)} × ${fmt(Math.abs(h), 2)}`, ok: Math.abs(w) > 0 && Math.abs(h) > 0 };
      }, 'Draw ellipse');
      case 'circle': return dragShape(e, pt, (a, b) => {
        const r = r4(Math.hypot(b.x - a.x, b.y - a.y));
        return { shape: { t: 'circle', cx: a.x, cy: a.y, r }, label: `r ${fmt(r, 2)}`, ok: r > 0, guide: `M${a.x} ${a.y}L${b.x} ${b.y}` };
      }, 'Draw circle', true);
      case 'polygon':
        if (S.polyOpts.regular) return dragShape(e, pt, (a, b, ev) => {
          const n = PID.clamp(Math.round(S.polyOpts.sides) || 6, 3, 24);
          const r = Math.hypot(b.x - a.x, b.y - a.y);
          let a0 = Math.atan2(b.y - a.y, b.x - a.x);
          if (ev.shiftKey) a0 = Math.round(a0 / (Math.PI / 12)) * (Math.PI / 12);
          return { shape: { t: 'polygon', pts: regularPts(a.x, a.y, r, n, a0) }, label: `${n} sides · r ${fmt(r, 2)}`, ok: r > 0 };
        }, 'Draw polygon', true);
        return polyDown(e, pt, true);
      case 'polyline': return polyDown(e, pt, false);
      case 'arc': return arcDown(e, pt);
      case 'text': {
        const p = addShape({ t: 'text', x: pt.x, y: pt.y, text: 'TEXT', size: 10, anchor: 'middle' }, 'Add text');
        setTool('select');
        S.sel = [p.__id];
        setTab('shape');
        focusInspectorField('text');
        return p;
      }
      case 'port': return placePort(pt0, alt);
      default: return null;
    }
  }

  function regularPts(cx, cy, r, n, a0) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = a0 + i * 2 * Math.PI / n;
      out.push([r4(cx + r * Math.cos(a)), r4(cy + r * Math.sin(a))]);
    }
    return out;
  }

  /** Press-drag-release shapes. clickTwo = a click without drag waits for a second click (lines, circles). */
  function dragShape(e, a, make, label, clickTwo) {
    if (S.draft && S.draft.pendingSecond) {
      // second click of a click-click line/circle
      const d = S.draft;
      S.draft = null;
      const res = make(d.a, snapPoint(S.cursor, { alt: e.altKey }), e);
      if (res.ok !== false && validDraft(res.shape)) addShape(res.shape, label);
      S.snapMark = null;
      render();
      return;
    }
    let moved = false;
    S.op = { kind: 'draw' };
    S.draft = { shape: null };
    const upd = ev => {
      const b = snapPoint(S.cursor, { alt: ev.altKey });
      if (!moved && Math.hypot(b.x - a.x, b.y - a.y) * S.view.zoom < 3) return;
      moved = true;
      const res = make(a, b, ev);
      S.draft = { shape: res.shape, label: { x: S.cursor.x, y: S.cursor.y, text: res.label }, guide: res.guide };
      render();
    };
    trackDrag(upd, ev => {
      S.op = null;
      if (!moved) {
        if (clickTwo) {
          S.draft = {
            a, pendingSecond: true, points: [[a.x, a.y]],
            update: (b, mev) => { const res = make(a, b, mev); S.draft.shape = res.shape; S.draft.label = { x: b.x, y: b.y, text: res.label }; S.draft.guide = res.guide; },
          };
          setHint('Click the second point (Esc cancels).');
        } else { S.draft = null; setHint('Drag to draw.'); }
        render();
        return;
      }
      const res = make(a, snapPoint(S.cursor, { alt: ev.altKey }), ev);
      S.draft = null; S.snapMark = null;
      if (res.ok !== false && validDraft(res.shape)) addShape(res.shape, label);
      else render();
    });
  }

  function validDraft(p) {
    if (!p) return false;
    if (p.t === 'line') return Math.hypot(p.x2 - p.x1, p.y2 - p.y1) > 1e-6;
    return true;
  }

  function polyDown(e, pt, closed) {
    let d = S.draft;
    if (!d || !d.poly) {
      d = S.draft = {
        poly: true, closed, pts: [[pt.x, pt.y]], points: [[pt.x, pt.y]],
        update: (b, ev) => {
          const last = d.pts[d.pts.length - 1];
          let c = b;
          if (ev && ev.shiftKey) c = constrain45({ x: last[0], y: last[1] }, b);
          d.cur = c;
          const pts = d.pts.concat([[c.x, c.y]]);
          d.shape = { t: closed && pts.length > 2 ? 'polygon' : 'polyline', pts };
          d.label = { x: c.x, y: c.y, text: `${d.pts.length} pt` };
        },
        finish: () => finishPoly(),
      };
      setHint(`Click the next point · double-click or Enter to ${closed ? 'close' : 'finish'} · Backspace removes the last point · Esc cancels`);
      render();
      return;
    }
    let c = pt;
    const last = d.pts[d.pts.length - 1];
    if (e.shiftKey) c = constrain45({ x: last[0], y: last[1] }, pt);
    // clicking the first point closes a polygon
    const first = d.pts[0];
    if (closed && d.pts.length >= 3 && Math.hypot(c.x - first[0], c.y - first[1]) * S.view.zoom < 8) return finishPoly();
    if (e.detail >= 2) return finishPoly(); // second click of a double-click: finish without adding
    if (Math.hypot(c.x - last[0], c.y - last[1]) < 1e-6) return;
    d.pts.push([c.x, c.y]);
    d.points = d.pts.slice();
    d.update(c, e);
    render();
  }

  function finishPoly() {
    const d = S.draft;
    if (!d || !d.poly) return;
    S.draft = null;
    S.snapMark = null;
    const pts = d.pts.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-6);
    const t = TOOLS.find(x => x.id === S.tool);
    setHint(t ? t.hint : '');
    if (pts.length < 2 || (d.closed && pts.length < 3)) { render(); return; }
    addShape({ t: d.closed ? 'polygon' : 'polyline', pts }, d.closed ? 'Draw polygon' : 'Draw polyline');
  }

  function arcDown(e, pt) {
    const d = S.draft;
    if (!d || !d.arc) {
      const st = S.draft = {
        arc: true, stage: 1, c: pt, points: [[pt.x, pt.y]],
        update: (b, ev) => {
          if (st.stage === 1) {
            st.guide = `M${st.c.x} ${st.c.y}L${b.x} ${b.y}`;
            st.label = { x: b.x, y: b.y, text: `r ${fmt(Math.hypot(b.x - st.c.x, b.y - st.c.y), 2)}` };
          } else {
            let a = Math.atan2(b.y - st.c.y, b.x - st.c.x) * 180 / Math.PI;
            if (ev && ev.shiftKey) a = Math.round(a / 45) * 45;
            let delta = a - st.lastA;
            while (delta > 180) delta -= 360;
            while (delta < -180) delta += 360;
            st.sweep += delta;
            st.lastA = a;
            const sweep = PID.clamp(st.sweep, -359.9, 359.9);
            st.shape = { t: 'arc', cx: st.c.x, cy: st.c.y, r: st.r, a0: r4(st.a0), a1: r4(st.a0 + sweep) };
            st.guide = `M${st.c.x} ${st.c.y}L${b.x} ${b.y}`;
            st.label = { x: b.x, y: b.y, text: `${fmt(sweep, 1)}°` };
          }
        },
      };
      setHint('Click the start point of the arc (sets the radius).');
      render();
      return;
    }
    if (d.stage === 1) {
      const r = Math.hypot(pt.x - d.c.x, pt.y - d.c.y);
      if (r < 1e-6) return;
      let a0 = Math.atan2(pt.y - d.c.y, pt.x - d.c.x) * 180 / Math.PI;
      if (e.shiftKey) a0 = Math.round(a0 / 45) * 45;
      Object.assign(d, { stage: 2, r: r4(r), a0, lastA: a0, sweep: 0 });
      d.points = [[d.c.x, d.c.y], [pt.x, pt.y]];
      setHint('Move around the centre to sweep the arc, then click the end point.');
      render();
      return;
    }
    S.draft = null;
    const t = TOOLS.find(x => x.id === 'arc');
    setHint(t.hint);
    if (d.shape && Math.abs(d.shape.a1 - d.shape.a0) > 0.5) addShape(d.shape, 'Draw arc');
    else render();
  }

  function placePort(pt0, alt) {
    const w = S.def.w, h = S.def.h;
    // snap the offset from the box centre to the 10-unit grid unless Alt is held
    const step = alt ? S.snap.size : 10;
    let p = snapPoint(pt0, { grid: step, noFeatures: true });
    if (!S.snap.on && !alt) p = { x: w / 2 + Math.round((pt0.x - w / 2) / 10) * 10, y: h / 2 + Math.round((pt0.y - h / 2) / 10) * 10 };
    const dists = [['W', Math.abs(p.x)], ['E', Math.abs(p.x - w)], ['N', Math.abs(p.y)], ['S', Math.abs(p.y - h)]];
    dists.sort((a, b) => a[1] - b[1]);
    const dir = dists[0][1] === dists[1][1] && p.x > 0 && p.x < w && p.y > 0 && p.y < h ? 'any' : dists[0][0];
    if (S.def.ports.some(q => Math.abs(q.x - p.x) < 1e-6 && Math.abs(q.y - p.y) < 1e-6)) { UI.toast('There is already a port at this point.', { type: 'warn' }); return; }
    const port = { id: uniquePortId(S.def), x: r4(p.x), y: r4(p.y), dir, kind: S.def.instrument ? 'signal' : 'process', __id: PID.uid('pt') };
    change('Add port', () => { S.def.ports.push(port); });
    S.sel = [port.__id];
    S.inspKey = '';
    render();
  }

  /* ================================================================================================================
   * Commands on the selection
   * ============================================================================================================== */

  function deleteSel() {
    if (!S.sel.length) return;
    const set = new Set(S.sel);
    change('Delete', () => {
      S.def.shapes = S.def.shapes.filter(s => !set.has(s.__id));
      S.def.ports = S.def.ports.filter(p => !set.has(p.__id));
    });
    S.sel = [];
    render();
  }

  function copySel(cut) {
    const shapes = selectedShapes(), ports = selPorts();
    if (!shapes.length && !ports.length) return false;
    clipboard.shapes = stripIds(shapes);
    clipboard.ports = stripIds(ports);
    if (cut) deleteSel();
    setHint(`${cut ? 'Cut' : 'Copied'} ${shapes.length + ports.length} object${shapes.length + ports.length === 1 ? '' : 's'}.`);
    return true;
  }

  function pasteClip(offset) {
    if (!clipboard.shapes.length && !clipboard.ports.length) return;
    const d = offset !== undefined ? offset : Math.max(S.snap.size, 5);
    const m = G.translate(d, d);
    const ids = [];
    change('Paste', () => {
      clipboard.shapes.forEach(s => { const q = keepId(transformShape(s, m), PID.uid('s')); S.def.shapes.push(q); ids.push(q.__id); });
      clipboard.ports.forEach(p => {
        const q = Object.assign(transformPort(p, m), { __id: PID.uid('pt') });
        q.id = uniquePortId(S.def, S.def.ports.some(x => x.id === q.id) ? q.id.replace(/\d+$/, '') || 'p' : q.id);
        S.def.ports.push(q); ids.push(q.__id);
      });
    });
    setSel(ids);
  }

  function duplicateSel() {
    const keep = { shapes: clipboard.shapes, ports: clipboard.ports };
    if (!copySel(false)) return;
    pasteClip();
    clipboard.shapes = keep.shapes; clipboard.ports = keep.ports;
    setHint('Duplicated.');
  }

  function transformSelection(m, label, wholeBox) {
    const shapes = selectedShapes(), ports = selPorts();
    change(label, () => {
      const all = wholeBox;
      S.def.shapes = S.def.shapes.map(s => (all || isSelected(s.__id) ? keepId(transformShape(s, m), s.__id) : s));
      S.def.ports = S.def.ports.map(p => (all || isSelected(p.__id) ? Object.assign(transformPort(p, m), { __id: p.__id }) : p));
    });
    return shapes.length + ports.length;
  }

  function selPivot() {
    const b = selectionBBox(false);
    if (!b) return null;
    // pivot on the snap grid so on-grid geometry stays on the grid
    const st = S.snap.on ? S.snap.size / 2 : 0;
    const q = (v, c) => (st ? c + Math.round((v - c) / st) * st : v);
    return { x: q(b.x + b.w / 2, S.def.w / 2), y: q(b.y + b.h / 2, S.def.h / 2) };
  }

  function rotateSel(deg) {
    if (!S.sel.length) {
      // rotate the whole symbol: box w/h swap, everything rotates about the box centre
      const w = S.def.w, h = S.def.h;
      const m = G.multiply(G.translate(h / 2, w / 2), G.rotate(deg), G.translate(-w / 2, -h / 2));
      change('Rotate symbol', () => {
        S.def.shapes = S.def.shapes.map(s => keepId(transformShape(s, m), s.__id));
        S.def.ports = S.def.ports.map(p => Object.assign(transformPort(p, m), { __id: p.__id }));
        S.def.w = h; S.def.h = w;
      });
      return;
    }
    const c = selPivot();
    transformSelection(G.rotate(deg, c.x, c.y), 'Rotate');
  }

  function flipSel(axis) {
    const whole = !S.sel.length;
    const c = whole ? { x: S.def.w / 2, y: S.def.h / 2 } : selPivot();
    const m = G.multiply(G.translate(c.x, c.y), axis === 'h' ? G.scale(-1, 1) : G.scale(1, -1), G.translate(-c.x, -c.y));
    transformSelection(m, axis === 'h' ? 'Flip horizontal' : 'Flip vertical', whole);
  }

  function nudge(dx, dy) {
    if (!S.sel.length) return;
    transformSelection(G.translate(dx, dy), 'Nudge');
  }

  function reorderSel(mode) {
    const sel = new Set(S.sel);
    if (!S.def.shapes.some(s => sel.has(s.__id))) return;
    change('Arrange', () => {
      const a = S.def.shapes;
      if (mode === 'front') S.def.shapes = a.filter(s => !sel.has(s.__id)).concat(a.filter(s => sel.has(s.__id)));
      else if (mode === 'back') S.def.shapes = a.filter(s => sel.has(s.__id)).concat(a.filter(s => !sel.has(s.__id)));
      else if (mode === 'forward') { for (let i = a.length - 2; i >= 0; i--) if (sel.has(a[i].__id) && !sel.has(a[i + 1].__id)) { const t = a[i]; a[i] = a[i + 1]; a[i + 1] = t; } }
      else if (mode === 'backward') { for (let i = 1; i < a.length; i++) if (sel.has(a[i].__id) && !sel.has(a[i - 1].__id)) { const t = a[i]; a[i] = a[i - 1]; a[i - 1] = t; } }
    });
  }

  function alignSel(how) {
    const shapes = selectedShapes();
    if (!shapes.length) return;
    const ref = shapes.length > 1 ? selectionBBox(true) : { x: 0, y: 0, w: S.def.w, h: S.def.h };
    change('Align', () => {
      S.def.shapes = S.def.shapes.map(s => {
        if (!isSelected(s.__id)) return s;
        const b = shapeBBox(s);
        if (!b) return s;
        let dx = 0, dy = 0;
        if (how === 'left') dx = ref.x - b.x;
        else if (how === 'center') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
        else if (how === 'right') dx = ref.x + ref.w - (b.x + b.w);
        else if (how === 'top') dy = ref.y - b.y;
        else if (how === 'middle') dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
        else if (how === 'bottom') dy = ref.y + ref.h - (b.y + b.h);
        return keepId(transformShape(s, G.translate(r4(dx), r4(dy))), s.__id);
      });
    });
  }

  function selectAll() { setSel(S.def.shapes.map(s => s.__id).concat(S.def.ports.map(p => p.__id))); }

  function onContextMenu(e) {
    e.preventDefault();
    if (!S || S.op) return;
    if (S.draft) { S.draft = null; render(); return; }
    const hit = hitAt(e);
    const id = hit.shape || hit.port;
    if (id && !isSelected(id)) setSel([id]);
    const has = S.sel.length > 0, hasShape = selectedShapes().length > 0;
    const sc = k => PID.Commands && PID.Commands.format ? PID.Commands.format(k) : k;
    const items = [
      { label: 'Cut', icon: 'cut', shortcut: sc('Ctrl+X'), disabled: !has, onClick: () => copySel(true) },
      { label: 'Copy', icon: 'copy', shortcut: sc('Ctrl+C'), disabled: !has, onClick: () => copySel(false) },
      { label: 'Paste', icon: 'paste', shortcut: sc('Ctrl+V'), disabled: !clipboard.shapes.length && !clipboard.ports.length, onClick: () => pasteClip() },
      { label: 'Duplicate', icon: 'duplicate', shortcut: sc('Ctrl+D'), disabled: !has, onClick: () => duplicateSel() },
      { label: 'Delete', icon: 'trash', shortcut: 'Del', disabled: !has, danger: true, onClick: () => deleteSel() },
      '-',
      { label: 'Bring to front', icon: 'd-front', shortcut: sc('Ctrl+Shift+]'), disabled: !hasShape, onClick: () => reorderSel('front') },
      { label: 'Bring forward', shortcut: sc('Ctrl+]'), disabled: !hasShape, onClick: () => reorderSel('forward') },
      { label: 'Send backward', shortcut: sc('Ctrl+['), disabled: !hasShape, onClick: () => reorderSel('backward') },
      { label: 'Send to back', icon: 'd-back', shortcut: sc('Ctrl+Shift+['), disabled: !hasShape, onClick: () => reorderSel('back') },
      '-',
      { label: has ? 'Rotate 90°' : 'Rotate symbol 90°', icon: 'rotate-cw', shortcut: 'Shift+R', onClick: () => rotateSel(90) },
      { label: 'Flip horizontal', icon: 'flip-h', shortcut: 'Shift+H', onClick: () => flipSel('h') },
      { label: 'Flip vertical', icon: 'flip-v', shortcut: 'Shift+V', onClick: () => flipSel('v') },
      '-',
      { label: 'Select all', shortcut: sc('Ctrl+A'), onClick: () => selectAll() },
      { label: 'Fit box to content', icon: 'fit', onClick: () => fitBoxToContent() },
    ];
    UI.contextMenu(e.clientX, e.clientY, items);
  }

  /* ================================================================================================================
   * Keyboard
   * ============================================================================================================== */

  function onKeyDown(e) {
    if (!S || UI.topModal() !== S.modal) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key;
    const typing = UI.isTyping(e);
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (ctrl && (k === 's' || k === 'S')) { done(); if (typing && e.target.blur) e.target.blur(); save(false); return; }
    if (typing) {
      if (k === 'Escape') { done(); e.target.blur(); focusCanvas(); }
      return; // the field handles everything else (and the modal stops propagation)
    }
    if (S.ui.start && !S.ui.start.hidden) {
      if (k === 'Escape') { done(); requestClose(); }
      return;
    }
    if (k === ' ' || e.code === 'Space') { done(); if (!S.space) { S.space = true; updateCursor(); } return; }
    if (k === 'Escape') {
      done();
      if (S.op) return cancelOp();
      if (S.draft) { S.draft = null; setTool(S.tool); return; }
      if (S.tool !== 'select') return setTool('select');
      if (S.sel.length) return setSel([]);
      return requestClose();
    }
    if (k === 'Enter') { if (S.draft && S.draft.finish) { done(); S.draft.finish(); } return; }
    if (S.op) return;
    if (ctrl) {
      const lk = k.toLowerCase();
      if (lk === 'z' && !e.shiftKey) { done(); return undo(); }
      if (lk === 'y' || (lk === 'z' && e.shiftKey)) { done(); return redo(); }
      if (lk === 'a') { done(); return selectAll(); }
      if (lk === 'c') { done(); return copySel(false); }
      if (lk === 'x') { done(); return copySel(true); }
      if (lk === 'v') { done(); return pasteClip(); }
      if (lk === 'd') { done(); return duplicateSel(); }
      if (k === ']' || e.code === 'BracketRight') { done(); return reorderSel(e.shiftKey ? 'front' : 'forward'); }
      if (k === '[' || e.code === 'BracketLeft') { done(); return reorderSel(e.shiftKey ? 'back' : 'backward'); }
      if (k === '0') { done(); return fitView(); }
      if (k === '+' || k === '=') { done(); return zoomBy(1.25); }
      if (k === '-') { done(); return zoomBy(0.8); }
      done(); // swallow other chords so app shortcuts never fire behind the designer
      return;
    }
    if (k === 'Delete' || k === 'Backspace') {
      done();
      if (S.draft && S.draft.poly) {
        const d = S.draft;
        if (d.pts.length > 1) { d.pts.pop(); d.points = d.pts.slice(); if (d.cur) d.update(d.cur, e); render(); } else { S.draft = null; render(); }
        return;
      }
      return deleteSel();
    }
    if (k.indexOf('Arrow') === 0) {
      done();
      const step = e.shiftKey || (S.snap.on && selPorts().length) ? 10 : (S.snap.on ? S.snap.size : 1);
      const dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0;
      const dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0;
      return nudge(dx, dy);
    }
    if (e.altKey) return;
    if (e.shiftKey) {
      const u = k.toUpperCase();
      if (u === 'R') { done(); return rotateSel(90); }
      if (u === 'H') { done(); return flipSel('h'); }
      if (u === 'V') { done(); return flipSel('v'); }
      return;
    }
    if (k === '+' || k === '=') { done(); return zoomBy(1.25); }
    if (k === '-') { done(); return zoomBy(0.8); }
    if (k === '0') { done(); return fitView(); }
    if (k === '1') { done(); return zoomTo100(); }
    if (k === 'w' || k === 'W') { done(); return toggleWire(); }
    const tool = TOOL_BY_KEY[k.toUpperCase()];
    if (tool && k.length === 1) { done(); setTool(tool); }
  }

  function onKeyUp(e) {
    if (!S) return;
    if (e.key === ' ' || e.code === 'Space') { S.space = false; updateCursor(); }
  }

  /* ================================================================================================================
   * Box / ports helpers
   * ============================================================================================================== */

  /** Resize the box keeping the content centred (shapes and ports move by half the size change). */
  function setBoxSize(nw, nh) {
    nw = +nw; nh = +nh;
    if (!(nw > 0) || !(nh > 0)) return;
    const dx = (nw - S.def.w) / 2, dy = (nh - S.def.h) / 2;
    change('Resize box', () => {
      const m = G.translate(r4(dx), r4(dy));
      S.def.shapes = S.def.shapes.map(s => keepId(transformShape(s, m), s.__id));
      S.def.ports = S.def.ports.map(p => Object.assign(transformPort(p, m), { __id: p.__id }));
      S.def.w = r4(nw); S.def.h = r4(nh);
    });
  }

  /** Shrink/grow the box around shapes + ports; the new centre stays on the old 10-grid so ports stay valid. */
  function fitBoxToContent() {
    let b = shapesBBox(S.def.shapes);
    for (const p of S.def.ports) b = G.unionBox(b, { x: p.x, y: p.y, w: 0, h: 0 });
    if (!b) { UI.toast('Nothing to fit — draw something first.', { type: 'warn' }); return; }
    const w = S.def.w, h = S.def.h;
    const cx0 = w / 2 + Math.round((b.x + b.w / 2 - w / 2) / 10) * 10;
    const cy0 = h / 2 + Math.round((b.y + b.h / 2 - h / 2) / 10) * 10;
    const hw = Math.max(5, Math.ceil(Math.max(cx0 - b.x, b.x + b.w - cx0) / 5 - 1e-6) * 5);
    const hh = Math.max(5, Math.ceil(Math.max(cy0 - b.y, b.y + b.h - cy0) / 5 - 1e-6) * 5);
    const m = G.translate(r4(hw - cx0), r4(hh - cy0));
    change('Fit box to content', () => {
      S.def.shapes = S.def.shapes.map(s => keepId(transformShape(s, m), s.__id));
      S.def.ports = S.def.ports.map(p => Object.assign(transformPort(p, m), { __id: p.__id }));
      S.def.w = 2 * hw; S.def.h = 2 * hh;
    });
    requestAnimationFrame(() => fitView());
  }

  function snapPortsToGrid() {
    change('Snap ports to grid', () => {
      const cx = S.def.w / 2, cy = S.def.h / 2;
      S.def.ports.forEach(p => { p.x = r4(cx + Math.round((p.x - cx) / 10) * 10); p.y = r4(cy + Math.round((p.y - cy) / 10) * 10); });
    });
  }

  function fixInlinePorts() {
    change('Fix inline ports', () => {
      const w = S.def.w, h = S.def.h;
      const ps = S.def.ports;
      let a = ps.find(p => p.dir === 'W') || ps.slice().sort((p, q) => p.x - q.x)[0];
      let b = ps.find(p => p !== a && p.dir === 'E') || ps.filter(p => p !== a).sort((p, q) => q.x - p.x)[0];
      const y = a ? a.y : (b ? b.y : h / 2);
      if (!a) { a = { id: uniquePortId(S.def, 'in'), x: 0, y, dir: 'W', kind: 'process', __id: PID.uid('pt') }; ps.push(a); }
      if (!b) { b = { id: uniquePortId(S.def, 'out'), x: w, y, dir: 'E', kind: 'process', __id: PID.uid('pt') }; ps.push(b); }
      a.dir = 'W'; b.dir = 'E'; b.y = a.y;
      if (b.x <= a.x) b.x = w;
      S.def.ports = [a, b].concat(ps.filter(p => p !== a && p !== b));
    });
  }

  /* ================================================================================================================
   * Inspector
   * ============================================================================================================== */

  function refreshInspector() {
    if (!S || !S.ui) return;
    const pane = S.ui.panes[S.tab];
    const key = inspectorKey();
    let refocus = -1;
    if (key !== S.inspKey) {
      S.inspKey = key;
      S.syncs = [];
      const scroll = pane.scrollTop;
      const ae = document.activeElement;
      if (ae && pane.contains(ae)) refocus = Array.from(pane.querySelectorAll(FOCUSABLE)).indexOf(ae);
      pane.textContent = '';
      if (S.tab === 'shape') buildShapePane(pane);
      else if (S.tab === 'symbol') buildSymbolPane(pane);
      else buildPreviewPane(pane);
      pane.scrollTop = scroll;
    }
    for (const f of S.syncs) { try { f(); } catch (e) { console.error('[PID.Designer] inspector sync failed:', e); } }
    if (refocus >= 0) {
      // a rebuild must not steal the focus from the field the user just tabbed into
      const f = pane.querySelectorAll(FOCUSABLE)[refocus];
      if (f) { try { f.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    }
    if (S.tab === 'preview') refreshPreview();
  }

  function inspectorKey() {
    const d = S.def;
    if (S.tab === 'shape') {
      const sh = selectedShapes(), ps = selPorts();
      return ['shape', S.tool, sh.map(s => s.__id + ':' + s.t + ':' + (s.bind || '') + ':' + (s.dash && DASH_OPTS.every(o => o[0] !== s.dash) ? 'c' : '') + paintMode(s.stroke, 'stroke') + paintMode(s.fill, 'fill')).join(','),
        ps.map(p => p.__id).join(','), sh.length ? '' : d.shapes.map(s => s.__id + s.t).join(','), S.polyOpts.regular, d.fields.map(f => f.key).join(',')].join('|');
    }
    if (S.tab === 'symbol') {
      const pr = problems(d).map(p => p.level + p.msg).join(';');
      return ['symbol', d.ports.map(p => p.__id).join(','), d.fields.map(f => f.type).join(','), d.inline, d.equipment, d.instrument, pr, d.category, S.extraCats || ''].join('|');
    }
    return 'preview';
  }

  /* ---- small form builders bound to the working def ---- */

  function section(title, ...children) {
    return el('div', { class: 'dz-sec' }, title ? el('div', { class: 'dz-sec-title' }, title) : null, ...children);
  }
  function row(label, ...controls) {
    return el('div', { class: 'dz-row' }, el('label', { class: 'dz-row-label' }, label), el('div', { class: 'dz-row-ctl' }, ...controls));
  }

  /** Number input bound to get()/set(v) (set runs inside an undo step). */
  function numInput(get, set, opts = {}) {
    const inp = el('input', { class: 'input input-sm dz-num', type: 'number', step: opts.step || 'any', min: opts.min, max: opts.max, placeholder: opts.placeholder || '', 'aria-label': opts.label || '' });
    inp.addEventListener('change', () => {
      if (inp.value === '' && !opts.allowEmpty) { inp.value = fmtNum(get()); return; }
      const v = inp.value === '' ? '' : +inp.value;
      if (v !== '' && !isFinite(v)) return;
      change(opts.undo || 'Edit', () => set(v));
    });
    S.syncs.push(() => { if (document.activeElement !== inp) inp.value = fmtNum(get()); });
    return inp;
  }
  const fmtNum = v => (v === undefined || v === null || v === '' || v === MIXED ? '' : String(r4(v)));
  function textInput(get, set, opts = {}) {
    const inp = el(opts.rows ? 'textarea' : 'input', Object.assign({ class: 'input input-sm' + (opts.mono ? ' mono' : ''), spellcheck: 'false', placeholder: opts.placeholder || '', 'aria-label': opts.label || '' }, opts.rows ? { rows: opts.rows } : { type: 'text' }));
    if (opts.field) inp.dataset.field = opts.field;
    if (opts.rows && opts.enterCommits) {
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault(); e.stopPropagation();
          inp.dispatchEvent(new Event('change'));
          focusCanvas();
        }
      });
    }
    inp.addEventListener('change', () => {
      const v = inp.value;
      if (opts.validate) { const msg = opts.validate(v); inp.classList.toggle('invalid', !!msg); inp.title = msg || ''; if (msg) return; }
      change(opts.undo || 'Edit', () => set(v));
    });
    S.syncs.push(() => { if (document.activeElement !== inp) { const v = get(); inp.value = v === MIXED ? '' : (v === undefined || v === null ? '' : String(v)); if (v === MIXED) inp.placeholder = 'Mixed'; } });
    return inp;
  }
  function selectInput(options, get, set, opts = {}) {
    const s = el('select', { class: 'select input-sm', 'aria-label': opts.label || '' }, ...options.map(o => el('option', { value: String(o[0]) }, o[1])));
    s.addEventListener('change', () => change(opts.undo || 'Edit', () => set(s.value)));
    S.syncs.push(() => { const v = get(); s.value = v === MIXED ? '' : String(v === undefined || v === null ? '' : v); if (v === MIXED) s.selectedIndex = -1; });
    return s;
  }
  function checkInput(label, get, set, opts = {}) {
    const c = el('input', { type: 'checkbox', class: 'checkbox' });
    c.addEventListener('change', () => change(opts.undo || 'Edit', () => set(c.checked)));
    S.syncs.push(() => { const v = get(); c.indeterminate = v === MIXED; c.checked = v === true; });
    return el('label', { class: 'checkbox-label dz-check', 'data-tip': opts.tip || null }, c, el('span', null, label));
  }
  function segInput(options, get, set, opts = {}) {
    const wrap = el('div', { class: 'seg dz-seg' + (opts.block ? ' block' : ''), role: 'group', 'aria-label': opts.label || '' });
    const btns = options.map(o => {
      const b = el('button', { type: 'button', 'data-tip': o[2] || null, html: o[3] ? icon(o[3], 14) : null }, o[3] ? null : o[1]);
      if (o[3]) b.setAttribute('aria-label', o[1]);
      b.addEventListener('click', () => change(opts.undo || 'Edit', () => set(o[0])));
      wrap.appendChild(b);
      return b;
    });
    S.syncs.push(() => { const v = get(); btns.forEach((b, i) => b.classList.toggle('active', String(options[i][0]) === String(v))); });
    return wrap;
  }

  const MIXED = { mixed: true };
  /** Common value of key over shapes (MIXED when they differ). */
  function common(list, fn) {
    if (!list.length) return undefined;
    const v0 = fn(list[0]);
    for (let i = 1; i < list.length; i++) if (JSON.stringify(fn(list[i])) !== JSON.stringify(v0)) return MIXED;
    return v0;
  }

  function paintMode(v, kind) {
    if (v === undefined || v === null || v === '') return kind === 'fill' ? 'none' : 'auto';
    if (v === 'currentColor') return kind === 'fill' ? 'solid' : 'auto';
    if (v === 'none') return 'none';
    if (v === 'paper') return 'paper';
    return 'color';
  }

  function focusInspectorField(name) {
    setTab('shape');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!S) return;
      refreshInspector();
      const f = S.ui.panes.shape.querySelector(`[data-field="${name}"]`);
      if (f) { f.focus(); if (f.select) f.select(); }
    }));
  }

  /* ---- Shape pane ---- */

  function buildShapePane(pane) {
    const shapes = selectedShapes(), ports = selPorts();
    if (S.tool === 'polygon') pane.appendChild(polygonSection());
    if (!shapes.length && !ports.length) return buildEmptyShapePane(pane);
    if (ports.length && !shapes.length) return buildPortPane(pane, ports);
    const one = shapes.length === 1 ? shapes[0] : null;
    const head = el('div', { class: 'dz-pane-head' },
      el('span', { class: 'dz-pane-title' }, one ? typeLabel(one) : `${shapes.length} shapes`),
      el('span', { class: 'spacer' }),
      iconBtn('duplicate', 'Duplicate (Ctrl+D)', () => duplicateSel(), { class: 'icon-btn sm' }),
      iconBtn('d-front', 'Bring to front', () => reorderSel('front'), { class: 'icon-btn sm' }),
      iconBtn('d-back', 'Send to back', () => reorderSel('back'), { class: 'icon-btn sm' }),
      iconBtn('trash', 'Delete (Del)', () => deleteSel(), { class: 'icon-btn sm danger' }));
    pane.appendChild(head);
    if (ports.length) pane.appendChild(el('div', { class: 'dz-note' }, `${ports.length} port${ports.length > 1 ? 's' : ''} also selected.`));
    if (one) pane.appendChild(geometrySection(one));
    else pane.appendChild(section('Arrange', alignRow()));
    pane.appendChild(styleSection(shapes));
    const texts = shapes.filter(s => s.t === 'text');
    if (texts.length && texts.length === shapes.length) pane.appendChild(textSection(texts));
    pane.appendChild(advancedSection(shapes));
  }

  function typeLabel(p) {
    return ({ line: 'Line', rect: 'Rectangle', circle: 'Circle', ellipse: 'Ellipse', polyline: 'Polyline', polygon: 'Polygon', path: 'Path', arc: 'Arc', text: 'Text', image: 'Image' })[p.t] || p.t;
  }

  function alignRow() {
    const b = (ic, how, tip) => iconBtn(ic, tip, () => alignSel(how), { class: 'icon-btn sm' });
    return el('div', { class: 'dz-btnrow' },
      b('align-left', 'left', 'Align left'), b('align-center', 'center', 'Align centres'), b('align-right', 'right', 'Align right'),
      el('span', { class: 'divider-v' }),
      b('align-top', 'top', 'Align top'), b('align-middle', 'middle', 'Align middles'), b('align-bottom', 'bottom', 'Align bottom'));
  }

  function geometrySection(p) {
    const id = p.__id;
    const cur = () => shapeById(id) || {};
    const num = (k, label, o = {}) => row(label, numInput(() => cur()[k], v => { const s = shapeById(id); if (s) s[k] = v === '' ? undefined : v; }, Object.assign({ undo: 'Edit geometry', label }, o)));
    const pair = (k1, l1, k2, l2, o) => el('div', { class: 'dz-pair' }, num(k1, l1, o), num(k2, l2, o));
    const body = [];
    switch (p.t) {
      case 'line': body.push(pair('x1', 'X1', 'y1', 'Y1'), pair('x2', 'X2', 'y2', 'Y2')); break;
      case 'rect': body.push(pair('x', 'X', 'y', 'Y'), pair('w', 'W', 'h', 'H', { min: 0 }), num('rx', 'Corner r', { min: 0, allowEmpty: true, placeholder: '0' })); break;
      case 'image': body.push(pair('x', 'X', 'y', 'Y'), pair('w', 'W', 'h', 'H', { min: 0 }),
        row('', el('button', { type: 'button', class: 'btn btn-sm', onClick: () => replaceImage(id) }, el('span', { class: 'btn-icon', html: icon('image', 14) }), 'Replace image…'))); break;
      case 'circle': body.push(pair('cx', 'CX', 'cy', 'CY'), num('r', 'Radius', { min: 0 })); break;
      case 'ellipse': body.push(pair('cx', 'CX', 'cy', 'CY'), pair('rx', 'RX', 'ry', 'RY', { min: 0 })); break;
      case 'arc': body.push(pair('cx', 'CX', 'cy', 'CY'), num('r', 'Radius', { min: 0 }), pair('a0', 'Start °', 'a1', 'End °'),
        el('div', { class: 'dz-hint' }, '0° = +x (right), angles grow clockwise. End > start sweeps clockwise.')); break;
      case 'text': body.push(pair('x', 'X', 'y', 'Y'), el('div', { class: 'dz-hint' }, 'The anchor point is the vertical centre of the text.')); break;
      case 'polyline': case 'polygon': {
        body.push(row('Points', textInput(() => (cur().pts || []).map(q => `${r4(q[0])}, ${r4(q[1])}`).join('\n'), v => {
          const s = shapeById(id); if (s) s.pts = parsePts(v);
        }, { rows: 5, mono: true, undo: 'Edit points', validate: v => (parsePts(v).length >= (p.t === 'polygon' ? 3 : 2) ? '' : `Enter at least ${p.t === 'polygon' ? 3 : 2} points as “x, y” lines.`) })));
        body.push(el('div', { class: 'dz-hint' }, 'Drag the round handles on the canvas to move points; double-click a segment to add a point.'));
        body.push(row('', el('button', { type: 'button', class: 'btn btn-sm', onClick: () => change(p.t === 'polygon' ? 'Open polygon' : 'Close polyline', () => { const s = shapeById(id); if (s) s.t = s.t === 'polygon' ? 'polyline' : 'polygon'; }) }, p.t === 'polygon' ? 'Convert to polyline' : 'Close as polygon')));
        break;
      }
      case 'path':
        body.push(row('Path data', textInput(() => cur().d, v => { const s = shapeById(id); if (s) s.d = v.trim(); }, {
          rows: 4, mono: true, undo: 'Edit path', validate: v => (PID.Geom.parsePath && PID.Geom.parsePath(v).length ? '' : 'Not valid SVG path data.'),
        })));
        body.push(el('div', { class: 'dz-hint' }, 'Paths move, scale, rotate and flip as a whole. Edit the data above for fine changes.'));
        break;
      default: break;
    }
    if (p.t !== 'text') {
      const bh = el('div', { class: 'dz-hint mono' });
      S.syncs.push(() => { const b = shapeBBox(shapeById(id)); bh.textContent = b ? `Bounds ${fmt(b.x, 2)}, ${fmt(b.y, 2)} · ${fmt(b.w, 2)} × ${fmt(b.h, 2)}` : ''; });
      body.push(bh);
    }
    return section('Geometry', ...body);
  }

  function parsePts(v) {
    const nums = String(v || '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [];
    const out = [];
    for (let i = 0; i + 1 < nums.length; i += 2) out.push([r4(+nums[i]), r4(+nums[i + 1])]);
    return out;
  }

  function styleSection(shapes) {
    const ids = shapes.map(s => s.__id);
    const live = () => ids.map(shapeById).filter(Boolean);
    const setAll = fn => live().forEach(fn);
    const nonText = shapes.filter(s => s.t !== 'text' && s.t !== 'image');
    const body = [];
    if (nonText.length) {
      const nids = nonText.map(s => s.__id);
      const nlive = () => nids.map(shapeById).filter(Boolean);
      // stroke
      const strokeMode = () => common(nlive(), s => paintMode(s.stroke, 'stroke'));
      const sc = colorInput(() => common(nlive(), s => s.stroke), v => nlive().forEach(s => { s.stroke = v; }), 'Stroke colour');
      body.push(row('Stroke', segInput([['auto', 'Auto', 'Line colour (follows the component colour)'], ['none', 'None'], ['paper', 'Paper', 'Sheet white — masks lines behind'], ['color', 'Colour']],
        strokeMode, v => nlive().forEach(s => { if (v === 'auto') delete s.stroke; else if (v === 'none') s.stroke = 'none'; else if (v === 'paper') s.stroke = 'paper'; else s.stroke = /^#/.test(s.stroke || '') ? s.stroke : '#c62828'; }), { undo: 'Stroke' }),
      strokeMode() === 'color' ? sc : null));
      // fill (lines have no fill)
      const fillable = nonText.filter(s => s.t !== 'line');
      if (fillable.length) {
        const fids = fillable.map(s => s.__id);
        const flive = () => fids.map(shapeById).filter(Boolean);
        const fillMode = () => common(flive(), s => paintMode(s.fill, 'fill'));
        const fc = colorInput(() => common(flive(), s => s.fill), v => flive().forEach(s => { s.fill = v; }), 'Fill colour');
        body.push(row('Fill', segInput([['none', 'None'], ['solid', 'Solid', 'Filled with the line colour'], ['paper', 'Paper', 'Sheet white'], ['color', 'Colour']],
          fillMode, v => flive().forEach(s => { if (v === 'none') delete s.fill; else if (v === 'solid') s.fill = 'currentColor'; else if (v === 'paper') s.fill = 'paper'; else s.fill = /^#/.test(s.fill || '') ? s.fill : '#bbdefb'; }), { undo: 'Fill' }),
        fillMode() === 'color' ? fc : null));
      }
      body.push(row('Width', numInput(() => { const v = common(nlive(), s => (s.sw === undefined || s.sw === '' ? SY.STROKE : +s.sw)); return v; },
        v => nlive().forEach(s => { if (v === '' || v === SY.STROKE) delete s.sw; else s.sw = Math.max(0, v); }), { step: 0.25, min: 0, undo: 'Stroke width', placeholder: String(SY.STROKE), label: 'Stroke width' }),
      el('div', { class: 'dz-chips' }, ...[0.75, 1, 1.5, 2.5].map(v => el('button', { type: 'button', class: 'dz-chip', onClick: () => change('Stroke width', () => nlive().forEach(s => { if (v === SY.STROKE) delete s.sw; else s.sw = v; })) }, String(v))))));
      const dashVal = () => common(nlive(), s => { const d = s.dash || ''; return DASH_OPTS.some(o => o[0] === d) ? d : 'custom'; });
      const dashSel = selectInput(DASH_OPTS, dashVal, v => nlive().forEach(s => { if (v === '') delete s.dash; else if (v === 'custom') s.dash = DASH_OPTS.some(o => o[0] === s.dash) && s.dash ? SY.DASHES[s.dash] : (s.dash || '4 2'); else s.dash = v; }), { undo: 'Dash', label: 'Dash style' });
      body.push(row('Dash', dashSel, dashVal() === 'custom' ? textInput(() => common(nlive(), s => s.dash), v => nlive().forEach(s => { s.dash = v.trim() || undefined; }), { mono: true, placeholder: '4 2', undo: 'Dash' }) : null));
    }
    body.push(row('Opacity', numInput(() => common(live(), s => (s.opacity === undefined || s.opacity === '' ? 1 : +s.opacity)), v => setAll(s => { if (v === '' || v >= 1) delete s.opacity; else s.opacity = PID.clamp(v, 0, 1); }), { step: 0.05, min: 0, max: 1, undo: 'Opacity', placeholder: '1' })));
    return section('Style', ...body);
  }

  function colorInput(get, set, label) {
    const c = el('input', { type: 'color', class: 'input input-color dz-color', 'aria-label': label });
    c.addEventListener('change', () => change(label, () => set(c.value)));
    S.syncs.push(() => { const v = get(); c.value = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '#000000'; });
    return c;
  }

  function bindOptions() {
    const opts = [['', 'Static text'], ['tag', 'Tag (instance tag)'], ['fn', 'Function letters (fn)'], ['loop', 'Loop number (loop)']];
    const keys = new Set();
    S.def.fields.forEach(f => { if (f.key) keys.add(f.key); });
    stdKeysFor(S.def).forEach(k => { if (k !== 'fn' && k !== 'loop') keys.add(k); });
    keys.forEach(k => opts.push(['prop:' + k, `Property: ${k}`]));
    return opts;
  }

  function textSection(texts) {
    const ids = texts.map(s => s.__id);
    const live = () => ids.map(shapeById).filter(Boolean);
    const one = texts.length === 1;
    const body = [];
    const bindVal = () => common(live(), s => s.bind || '');
    const opts = bindOptions();
    const cur = bindVal();
    if (cur && cur !== MIXED && !opts.some(o => o[0] === cur)) opts.push([cur, cur]);
    body.push(row('Content', selectInput(opts, bindVal, v => live().forEach(s => { if (v) s.bind = v; else delete s.bind; }), { undo: 'Text binding', label: 'Text content source' })));
    if (one) {
      const isBound = !!(live()[0] && live()[0].bind);
      body.push(row(isBound ? 'Sample' : 'Text', textInput(() => (live()[0] || {}).text, v => live().forEach(s => { s.text = v; }), { rows: 2, field: 'text', enterCommits: true, undo: 'Edit text', placeholder: isBound ? 'Shown only when the bound value is empty in the palette' : 'Text' })));
    }
    body.push(row('Size', numInput(() => common(live(), s => +s.size || 10), v => live().forEach(s => { s.size = Math.max(1, v || 10); }), { step: 0.5, min: 1, undo: 'Font size', label: 'Font size' }),
      el('div', { class: 'dz-chips' }, ...[6, 8, 10, 12].map(v => el('button', { type: 'button', class: 'dz-chip', onClick: () => change('Font size', () => live().forEach(s => { s.size = v; })) }, String(v))))));
    body.push(row('Style', el('div', { class: 'dz-btnrow' },
      toggleBtn('bold', 'Bold', () => common(live(), s => !!s.bold), v => live().forEach(s => { if (v) s.bold = true; else delete s.bold; })),
      toggleBtn('italic', 'Italic', () => common(live(), s => !!s.italic), v => live().forEach(s => { if (v) s.italic = true; else delete s.italic; })),
      el('span', { class: 'divider-v' }),
      segInput([['start', 'Start', 'Anchor at start', 'align-left'], ['middle', 'Middle', 'Anchor at middle', 'align-center'], ['end', 'End', 'Anchor at end', 'align-right']],
        () => common(live(), s => s.anchor || 'middle'), v => live().forEach(s => { s.anchor = v; }), { undo: 'Text anchor', label: 'Text anchor' }))));
    const fillMode = () => common(live(), s => (s.fill === 'paper' ? 'paper' : /^#/.test(s.fill || '') ? 'color' : 'auto'));
    body.push(row('Colour', segInput([['auto', 'Auto'], ['paper', 'Paper'], ['color', 'Colour']], fillMode,
      v => live().forEach(s => { if (v === 'auto') delete s.fill; else if (v === 'paper') s.fill = 'paper'; else s.fill = /^#/.test(s.fill || '') ? s.fill : '#c62828'; }), { undo: 'Text colour' }),
    fillMode() === 'color' ? colorInput(() => common(live(), s => s.fill), v => live().forEach(s => { s.fill = v; }), 'Text colour') : null));
    body.push(checkInput('Keep upright when the component is rotated', () => common(live(), s => s.upright !== false), v => live().forEach(s => { if (v) delete s.upright; else s.upright = false; }), { undo: 'Upright text' }));
    return section('Text', ...body);
  }

  function toggleBtn(ic, label, get, set) {
    const b = el('button', { type: 'button', class: 'icon-btn sm', 'data-tip': label, 'aria-label': label, html: icon(ic, 14) });
    b.addEventListener('click', () => { const v = get(); change(label, () => set(!(v === true))); });
    S.syncs.push(() => { const v = get(); b.classList.toggle('active', v === true); b.setAttribute('aria-pressed', v === true ? 'true' : 'false'); });
    return b;
  }

  function advancedSection(shapes) {
    const ids = shapes.map(s => s.__id);
    const live = () => ids.map(shapeById).filter(Boolean);
    const sec = section('Advanced',
      row('Show when', textInput(() => common(live(), s => s.when || ''), v => live().forEach(s => { if (v.trim()) s.when = v.trim(); else delete s.when; }), {
        mono: true, placeholder: 'always', undo: 'Condition', label: 'Condition',
      })),
      el('div', { class: 'dz-hint' }, 'Draw this shape only when an instance property matches: “nc”, “!fo”, “type=ball|plug”, “a && b”. Hidden shapes are dimmed here.'));
    sec.classList.add('dz-sec-adv');
    return sec;
  }

  function buildPortPane(pane, ports) {
    const one = ports.length === 1 ? ports[0] : null;
    pane.appendChild(el('div', { class: 'dz-pane-head' },
      el('span', { class: 'dz-pane-title' }, one ? `Port “${one.id}”` : `${ports.length} ports`), el('span', { class: 'spacer' }),
      iconBtn('trash', 'Delete (Del)', () => deleteSel(), { class: 'icon-btn sm danger' })));
    if (one) {
      const id = one.__id;
      const cur = () => portById(id) || {};
      const upd = fn => { const p = portById(id); if (p) fn(p); };
      pane.appendChild(section('Port',
        row('Id', textInput(() => cur().id, v => upd(p => { p.id = v.trim(); }), { undo: 'Port id', field: 'portId', validate: v => (!v.trim() ? 'An id is required.' : S.def.ports.some(q => q.__id !== id && q.id === v.trim()) ? 'This id is already used.' : '') })),
        el('div', { class: 'dz-pair' },
          row('X', numInput(() => cur().x, v => upd(p => { p.x = +v || 0; }), { undo: 'Move port' })),
          row('Y', numInput(() => cur().y, v => upd(p => { p.y = +v || 0; }), { undo: 'Move port' }))),
        row('Direction', segInput(DIRS.map(d => [d, d === 'any' ? 'Any' : d]), () => cur().dir || 'any', v => upd(p => { p.dir = v; }), { undo: 'Port direction', block: true })),
        row('Kind', segInput([['process', 'Process'], ['signal', 'Signal']], () => cur().kind || 'process', v => upd(p => { p.kind = v; }), { undo: 'Port kind', block: true }))));
      const offHint = el('div', { class: 'dz-hint mono' });
      S.syncs.push(() => {
        const p = portById(id);
        if (!p) return;
        const ox = p.x - S.def.w / 2, oy = p.y - S.def.h / 2;
        const ok = offOK(ox) && offOK(oy);
        offHint.textContent = `Offset from centre ${fmt(ox, 2)}, ${fmt(oy, 2)}${ok ? ' ✓ on grid' : ' — not a multiple of 10'}`;
        offHint.classList.toggle('warn-text', !ok);
      });
      pane.lastChild.appendChild(offHint);
      pane.appendChild(el('div', { class: 'dz-note' }, 'Direction is the way a pipe leaves the port. Use Signal for instrument signal connections.'));
    } else {
      pane.appendChild(section('Ports', row('Kind', segInput([['process', 'Process'], ['signal', 'Signal']], () => common(selPorts(), p => p.kind || 'process'), v => selPorts().forEach(p => { p.kind = v; }), { undo: 'Port kind', block: true }))));
    }
  }

  function polygonSection() {
    const sides = el('input', { class: 'input input-sm dz-num', type: 'number', min: 3, max: 24, step: 1, value: String(S.polyOpts.sides), 'aria-label': 'Sides' });
    sides.addEventListener('change', () => { S.polyOpts.sides = PID.clamp(Math.round(+sides.value) || 6, 3, 24); sides.value = String(S.polyOpts.sides); });
    const pick = regular => () => { S.polyOpts.regular = regular; if (S.tool !== 'polygon') setTool('polygon'); else { S.inspKey = ''; render(); } };
    const mode = el('div', { class: 'seg dz-seg' },
      el('button', { type: 'button', class: S.polyOpts.regular ? '' : 'active', onClick: pick(false) }, 'Freeform'),
      el('button', { type: 'button', class: S.polyOpts.regular ? 'active' : '', onClick: pick(true) }, 'Regular'));
    const insertBtn = el('button', { type: 'button', class: 'btn btn-sm', onClick: () => insertRegular(S.polyOpts.sides) }, 'Insert in box');
    // with the Select tool (nothing selected) only the quick 'insert a regular polygon' action is offered
    if (S.tool !== 'polygon') {
      return section('Regular polygon',
        row('Sides', sides, insertBtn),
        el('div', { class: 'dz-hint' }, '“Insert in box” adds a regular polygon that fills the symbol box. The Polygon tool (G) draws freeform or regular polygons.'));
    }
    return section('Polygon tool',
      row('Mode', mode),
      row('Sides', sides, insertBtn),
      el('div', { class: 'dz-hint' }, 'Regular mode: drag from the centre to a corner (Shift snaps the rotation). “Insert in box” adds one that fills the symbol box.'));
  }

  function buildEmptyShapePane(pane) {
    const tool = TOOLS.find(t => t.id === S.tool);
    pane.appendChild(el('div', { class: 'dz-pane-head' }, el('span', { class: 'dz-pane-title' }, tool ? `${tool.label} tool` : 'Shape')));
    pane.appendChild(el('div', { class: 'dz-note' }, tool ? tool.hint : ''));
    if (S.tool === 'select') pane.appendChild(polygonSection());
    // object list
    const list = el('div', { class: 'dz-objlist' });
    if (!S.def.shapes.length && !S.def.ports.length) list.appendChild(el('div', { class: 'dz-empty' }, 'Nothing drawn yet. Pick a tool on the left, or import an SVG drawing.'));
    S.def.shapes.slice().reverse().forEach(s => {
      list.appendChild(el('button', { type: 'button', class: 'dz-obj', onClick: ev => setSel(ev.shiftKey ? S.sel.concat(s.__id) : [s.__id]), onMouseenter: () => { S.hover = s.__id; render(); }, onMouseleave: () => { S.hover = null; render(); } },
        el('span', { class: 'dz-obj-icon', html: icon(shapeIcon(s), 14) }), el('span', { class: 'truncate' }, objSummary(s)), s.when ? el('span', { class: 'badge badge-outline' }, 'if') : null));
    });
    S.def.ports.forEach(p => {
      list.appendChild(el('button', { type: 'button', class: 'dz-obj', onClick: () => setSel([p.__id]) },
        el('span', { class: 'dz-obj-icon port', html: icon('d-port', 14) }), el('span', { class: 'truncate' }, `Port ${p.id} · ${p.dir}`)));
    });
    pane.appendChild(section(`Objects (${S.def.shapes.length + S.def.ports.length})`, list));
    pane.appendChild(section('Shortcuts', el('div', { class: 'dz-keys' },
      ...[['V L P R E C A G T O', 'Tools'], ['Shift+R / H / V', 'Rotate · flip'], ['Ctrl+D', 'Duplicate'], ['Arrows', 'Nudge (Shift = 10)'], ['Space-drag', 'Pan'], ['Wheel', 'Zoom at cursor'], ['Alt', 'No snapping'], ['W', 'Thin / true line weights'], ['0 / 1', 'Fit · 100 %']]
        .map(([k, v]) => el('div', { class: 'dz-key' }, el('span', { class: 'kbd' }, k), el('span', { class: 'dim' }, v))))));
  }

  function shapeIcon(s) {
    return ({ line: 'line', rect: 'rect', circle: 'circle', ellipse: 'ellipse', polyline: 'd-polyline', polygon: 'd-polygon', path: 'pen-tool', arc: 'd-arc', text: 'text', image: 'image' })[s.t] || 'shapes';
  }
  function objSummary(s) {
    const n = v => fmt(+v || 0, 1);
    switch (s.t) {
      case 'text': return `Text “${s.bind ? '{' + s.bind + '}' : (s.text || '')}”`;
      case 'rect': return `Rectangle ${n(s.w)} × ${n(s.h)}`;
      case 'circle': return `Circle r ${n(s.r)}`;
      case 'ellipse': return `Ellipse ${n(s.rx)} × ${n(s.ry)}`;
      case 'line': return `Line ${n(Math.hypot(s.x2 - s.x1, s.y2 - s.y1))}`;
      case 'polyline': case 'polygon': return `${typeLabel(s)} · ${(s.pts || []).length} pts`;
      case 'arc': return `Arc r ${n(s.r)} · ${n(Math.abs(s.a1 - s.a0))}°`;
      default: return typeLabel(s);
    }
  }

  function insertRegular(n) {
    n = PID.clamp(Math.round(n) || 6, 3, 24);
    const r = Math.min(S.def.w, S.def.h) / 2;
    addShape({ t: 'polygon', pts: regularPts(S.def.w / 2, S.def.h / 2, r, n, -Math.PI / 2) }, 'Insert polygon');
  }

  /* ---- Symbol pane ---- */

  function categoryOptions() {
    const cats = SY.CATEGORIES.slice();
    const extra = new Set();
    SY.all().forEach(d => { if (d.category && cats.indexOf(d.category) < 0) extra.add(d.category); });
    if (S.def.category && cats.indexOf(S.def.category) < 0) extra.add(S.def.category);
    (S.extraCats || []).forEach(c => extra.add(c));
    return cats.concat(Array.from(extra).sort()).map(c => [c, c]).concat([['__new__', 'New category…']]);
  }

  function buildSymbolPane(pane) {
    const d = () => S.def;
    // problems
    const pr = problems(S.def);
    if (pr.length) {
      const list = el('div', { class: 'dz-problems' });
      pr.forEach(p => list.appendChild(el('div', { class: 'dz-problem ' + p.level },
        el('span', { class: 'dz-problem-icon', html: icon(p.level === 'error' ? 'x-circle' : 'alert', 14) }),
        el('span', { class: 'grow' }, p.msg),
        p.fix ? el('button', { type: 'button', class: 'btn btn-sm', onClick: () => p.fix.run() }, p.fix.label) : null)));
      pane.appendChild(list);
    }
    const catSel = selectInput(categoryOptions(), () => d().category, v => {
      if (v === '__new__') return; // handled below
      d().category = v;
    }, { undo: 'Category', label: 'Category' });
    catSel.addEventListener('change', async () => {
      if (catSel.value !== '__new__') return;
      catSel.value = S.def.category;
      const name = await UI.prompt('Name of the new palette category:', '', { title: 'New category', okLabel: 'Create', required: true });
      if (!S) return;
      if (name && name.trim()) {
        S.extraCats = (S.extraCats || []).concat(name.trim());
        change('Category', () => { S.def.category = name.trim(); });
      }
      focusCanvas();
    });
    pane.appendChild(section('Identity',
      row('Name *', textInput(() => d().name, v => { d().name = v; }, { undo: 'Rename', field: 'name', placeholder: 'e.g. Static mixer' })),
      row('Category', catSel),
      row('Keywords', textInput(() => d().keywords.join(', '), v => { d().keywords = v.split(/[,;]+/).map(s => s.trim()).filter(Boolean); }, { undo: 'Keywords', placeholder: 'comma, separated, search words' })),
      row('Description', textInput(() => d().description, v => { d().description = v; }, { rows: 2, undo: 'Description', placeholder: 'Optional' })),
      row('Legend text', textInput(() => d().legend, v => { d().legend = v; }, { undo: 'Legend text', placeholder: 'Same as the name' })),
      S.mode === 'edit' ? el('div', { class: 'dz-hint mono' }, `id ${S.origId}`) : null));

    pane.appendChild(section('Tag & label',
      el('div', { class: 'dz-pair' },
        row('Tag prefix', textInput(() => d().tagPrefix, v => { d().tagPrefix = v.trim().toUpperCase(); }, { undo: 'Tag prefix', placeholder: 'e.g. M' })),
        row('Label', selectInput([['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['right', 'Right']], () => d().labelPos, v => { d().labelPos = v; }, { undo: 'Label position' }))),
      checkInput('Show the tag on new instances', () => !!d().showTag, v => { d().showTag = v; }, { undo: 'Show tag' }),
      el('div', { class: 'dz-hint' }, 'New instances are tagged prefix-101, prefix-102 … Leave the prefix empty for untagged items.')));

    pane.appendChild(section('Behaviour',
      el('div', { class: 'dz-flags' },
        checkInput('Inline', () => !!d().inline, v => { d().inline = v; }, { undo: 'Inline', tip: '2-port item that can be dropped onto a pipe to split it (valves, fittings)' }),
        checkInput('Equipment', () => !!d().equipment, v => { d().equipment = v; }, { undo: 'Equipment', tip: 'Listed in equipment header, table and list' }),
        checkInput('Instrument', () => !!d().instrument, v => { d().instrument = v; if (v && !d().tagPrefix) d().tagPrefix = ''; }, { undo: 'Instrument', tip: 'Instrument bubble: tag = function letters + loop number' })),
      el('div', { class: 'dz-hint' }, 'Flags add the standard properties (equipment data, instrument function/loop/location, inline size).')));

    // box size changes keep the content centred (setBoxSize), so these inputs are not generic bound fields
    const boxInput = (key, label) => {
      const inp = el('input', { class: 'input input-sm dz-num', type: 'number', min: 1, step: 5, 'aria-label': label, 'data-field': 'box-' + key });
      inp.addEventListener('change', () => {
        const v = +inp.value;
        if (!(v > 0)) { inp.value = fmtNum(S.def[key]); return; }
        setBoxSize(key === 'w' ? v : S.def.w, key === 'h' ? v : S.def.h);
      });
      S.syncs.push(() => { if (document.activeElement !== inp) inp.value = fmtNum(S.def[key]); });
      return inp;
    };
    const boxW = boxInput('w', 'Box width'), boxH = boxInput('h', 'Box height');
    pane.appendChild(section('Symbol box',
      el('div', { class: 'dz-pair' }, row('Width', boxW), row('Height', boxH)),
      el('div', { class: 'dz-btnrow' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => fitBoxToContent() }, el('span', { class: 'btn-icon', html: icon('fit', 14) }), 'Fit box to content'),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => rotateSel90Whole() }, el('span', { class: 'btn-icon', html: icon('rotate-cw', 14) }), 'Rotate symbol')),
      el('div', { class: 'dz-hint' }, 'Instances are placed by the box centre. Use multiples of 10 (ideally 20) so ports land on the sheet grid.')));

    pane.appendChild(portsSection());
    pane.appendChild(fieldsSection());
  }

  function rotateSel90Whole() { const keep = S.sel; S.sel = []; rotateSel(90); S.sel = keep.filter(exists); render(); }

  function portsSection() {
    const tbl = el('div', { class: 'dz-table dz-ports' });
    tbl.appendChild(el('div', { class: 'dz-tr dz-th' }, el('span', null, 'Id'), el('span', null, 'X'), el('span', null, 'Y'), el('span', null, 'Dir'), el('span', null, 'Kind'), el('span', null, '')));
    if (!S.def.ports.length) tbl.appendChild(el('div', { class: 'dz-empty' }, 'No ports yet. Use the Port tool (O) and click on the outline.'));
    S.def.ports.forEach((p, i) => {
      const id = p.__id;
      const cur = () => portById(id) || {};
      const upd = fn => { const q = portById(id); if (q) fn(q); };
      const r = el('div', { class: 'dz-tr' + (isSelected(id) ? ' selected' : '') },
        textInput(() => cur().id, v => upd(q => { q.id = v.trim(); }), { undo: 'Port id', label: 'Port id' }),
        numInput(() => cur().x, v => upd(q => { q.x = +v || 0; }), { undo: 'Move port', label: 'X' }),
        numInput(() => cur().y, v => upd(q => { q.y = +v || 0; }), { undo: 'Move port', label: 'Y' }),
        selectInput(DIRS.map(x => [x, x === 'any' ? 'any' : x]), () => cur().dir || 'any', v => upd(q => { q.dir = v; }), { undo: 'Port direction', label: 'Direction' }),
        selectInput([['process', 'proc'], ['signal', 'sig']], () => cur().kind || 'process', v => upd(q => { q.kind = v; }), { undo: 'Port kind', label: 'Kind' }),
        iconBtn('x', 'Remove port', () => change('Delete port', () => { S.def.ports = S.def.ports.filter(q => q.__id !== id); }), { class: 'icon-btn sm danger' }));
      tbl.appendChild(r);
      r.addEventListener('focusin', () => { if (!isSelected(id)) { S.sel = [id]; render(); } });
      S.syncs.push(() => {
        const q = portById(id);
        if (!q) return;
        const ok = offOK(q.x - S.def.w / 2) && offOK(q.y - S.def.h / 2);
        r.classList.toggle('offgrid', !ok);
        r.classList.toggle('dup', S.def.ports.filter(o => o.id === q.id).length > 1 || !String(q.id).trim());
        r.classList.toggle('selected', isSelected(id));
      });
      void i;
    });
    return section(`Ports (${S.def.ports.length})`, tbl,
      el('div', { class: 'dz-btnrow' },
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => setTool('port') }, el('span', { class: 'btn-icon', html: icon('plus', 14) }), 'Add with Port tool'),
        el('button', { type: 'button', class: 'btn btn-sm', onClick: () => snapPortsToGrid(), disabled: !S.def.ports.length }, el('span', { class: 'btn-icon', html: icon('grid', 14) }), 'Snap ports to grid')),
      el('div', { class: 'dz-hint' }, 'Port offsets from the box centre must be multiples of 10. Inline items: first port = in (W), second = out (E).'));
  }

  function fieldsSection() {
    const tbl = el('div', { class: 'dz-fields' });
    if (!S.def.fields.length) tbl.appendChild(el('div', { class: 'dz-empty' }, 'No custom properties. Add fields that users fill in the Properties panel (e.g. size, rating).'));
    S.def.fields.forEach((f, i) => {
      const cur = () => S.def.fields[i] || {};
      const upd = fn => { const x = S.def.fields[i]; if (x) fn(x); };
      const card = el('div', { class: 'dz-field' },
        el('div', { class: 'dz-field-top' },
          textInput(() => cur().key, v => upd(x => { const old = x.key; x.key = v.trim(); renameBind(old, x.key); }), { undo: 'Field key', placeholder: 'key', mono: true, label: 'Key' }),
          textInput(() => cur().label, v => upd(x => { x.label = v; }), { undo: 'Field label', placeholder: 'Label', label: 'Label' }),
          selectInput(FIELD_TYPES.map(t => [t, t]), () => cur().type || 'text', v => upd(x => { x.type = v; if (v === 'select' && !x.options) x.options = [['a', 'Option A'], ['b', 'Option B']]; if (v === 'checkbox') x.default = !!x.default; }), { undo: 'Field type', label: 'Type' }),
          iconBtn('x', 'Remove field', () => change('Remove field', () => { S.def.fields.splice(i, 1); }), { class: 'icon-btn sm danger' })),
        el('div', { class: 'dz-field-bot' },
          f.type === 'checkbox'
            ? checkInput('Default on', () => !!cur().default, v => upd(x => { x.default = v; }), { undo: 'Field default' })
            : row('Default', textInput(() => cur().default, v => upd(x => { x.default = x.type === 'number' ? (v === '' ? '' : +v) : v; }), { undo: 'Field default', placeholder: '—' })),
          f.type === 'select' ? row('Options', textInput(() => (cur().options || []).map(o => (Array.isArray(o) ? (o[0] === o[1] ? o[0] : `${o[0]}=${o[1]}`) : String(o))).join(', '),
            v => upd(x => { x.options = v.split(',').map(s => s.trim()).filter(Boolean).map(s => { const k = s.indexOf('='); return k > 0 ? [s.slice(0, k).trim(), s.slice(k + 1).trim()] : [s, s]; }); }), { undo: 'Field options', placeholder: 'value=Label, value2=Label 2' })) : null));
      tbl.appendChild(card);
    });
    return section(`Custom properties (${S.def.fields.length})`, tbl,
      el('div', { class: 'dz-btnrow' }, el('button', { type: 'button', class: 'btn btn-sm', onClick: () => addField() }, el('span', { class: 'btn-icon', html: icon('plus', 14) }), 'Add property')),
      el('div', { class: 'dz-hint' }, 'Bind a text to “Property: key” to print the value inside the symbol; use keys in “Show when” conditions.'));
  }

  function renameBind(oldKey, newKey) {
    if (!oldKey || oldKey === newKey) return;
    S.def.shapes.forEach(s => { if (s.bind === 'prop:' + oldKey) s.bind = 'prop:' + newKey; });
  }

  function addField() {
    const keys = new Set(S.def.fields.map(f => f.key));
    let k = 'prop1';
    for (let i = 1; keys.has(k); i++) k = 'prop' + (i + 1);
    change('Add property', () => { S.def.fields.push({ key: k, label: 'Property', type: 'text', default: '' }); });
  }

  /* ---- Preview pane ---- */

  function buildPreviewPane(pane) {
    S.ui.prev = {
      thumb: el('div', { class: 'dz-prev-thumb paper-swatch' }),
      thumbSm: el('div', { class: 'dz-prev-thumb sm' }),
      name: el('div', { class: 'dz-prev-name truncate' }),
      sheet: el('div', { class: 'dz-prev-sheet' }),
      rot: el('div', { class: 'dz-prev-sheet' }),
      info: el('div', { class: 'dz-prev-info' }),
    };
    const P = S.ui.prev;
    pane.appendChild(section('Palette',
      el('div', { class: 'dz-prev-tile' }, P.thumb, el('div', { class: 'dz-prev-meta' }, P.name, P.info), P.thumbSm)));
    pane.appendChild(section('On the sheet (100 %)', P.sheet, el('div', { class: 'dz-hint' }, 'Actual sheet scale with a short pipe on each port and a sample tag (no tag when the prefix is empty).')));
    pane.appendChild(section('Rotated 90°', P.rot));
  }

  function refreshPreview() {
    const P = S.ui.prev;
    if (!P) return;
    const key = defJSON();
    if (key === S.previewKey) return;
    S.previewKey = key;
    let def;
    try { def = SY.normalize(Object.assign(buildDef(S.def, PREVIEW_ID), { updatedAt: Date.now() })); } catch (e) { console.error(e); return; }
    P.thumb.innerHTML = def.shapes.length ? SY.thumbnail(def, 48, { padding: 4 }) : '';
    P.thumbSm.innerHTML = def.shapes.length ? SY.thumbnail(def, 28, { padding: 2 }) : '';
    P.name.textContent = def.name || 'Unnamed component';
    P.info.textContent = `${def.category} · ${def.ports.length} port${def.ports.length === 1 ? '' : 's'}${def.tagPrefix ? ' · ' + def.tagPrefix + '-101' : ''}`;
    renderSheetPreview(P.sheet, def, 0);
    renderSheetPreview(P.rot, def, 90);
  }

  /** 100 % preview: the symbol as a real component in a throw-away silent doc, with stub pipes on its ports. */
  function renderSheetPreview(host, def, rot) {
    host.textContent = '';
    if (!def.shapes.length) { host.appendChild(el('div', { class: 'dz-empty' }, 'Draw something to see the preview.')); return; }
    const comp = { id: 'dzc', type: 'component', symbol: PREVIEW_ID, x: 0, y: 0, rot, flipX: false, flipY: false, scale: 1, tag: def.instrument || !def.tagPrefix ? '' : sampleTag(S.def), showTag: true, labelPos: def.labelPos, props: sampleProps(S.def) };
    if (def.instrument) { comp.props.fn = comp.props.fn && comp.props.fn !== 'XX' ? comp.props.fn : 'FIC'; comp.props.loop = '101'; comp.tag = `${comp.props.fn}-101`; }
    const items = [comp];
    const ports = SY.portsWorld(comp, def);
    const STUB = 30;
    ports.forEach((p, i) => {
      let v = G.dirVector(p.dir);
      if (!v.x && !v.y) { const dx = p.x, dy = p.y; v = Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) || 1 }; }
      const lt = p.kind === 'signal' ? 'electric' : 'process';
      items.push({ id: 'dzp' + i, type: 'pipe', lineType: lt, points: [[p.x + v.x * STUB, p.y + v.y * STUB], [p.x, p.y]], from: null, to: { item: 'dzc', port: p.id }, arrow: 'none', showLabel: false, lineNo: '', props: {} });
    });
    let doc;
    try { doc = new PID.Doc({ schema: 1, items, customSymbols: { [PREVIEW_ID]: def } }, { silent: true }); } catch (e) { console.error('[PID.Designer] preview doc failed:', e); return; }
    const sv = PID.svg;
    const svgEl = sv('svg', { class: 'dz-prev-svg', xmlns: PID.svgNS });
    const g = sv('g', { color: '#000' });
    svgEl.appendChild(g);
    host.appendChild(svgEl);
    try { PID.Render.renderStatic(doc, g, { jumps: false }); } catch (e) { console.error('[PID.Designer] preview render failed:', e); }
    let b = null;
    try { const bb = g.getBBox(); if (bb && bb.width) b = { x: bb.x, y: bb.y, w: bb.width, h: bb.height }; } catch (e) { /* not rendered yet */ }
    if (!b) b = doc.bounds() || { x: -def.w, y: -def.h, w: 2 * def.w, h: 2 * def.h };
    b = G.expandBox(b, 12);
    svgEl.setAttribute('viewBox', [b.x, b.y, b.w, b.h].map(v => fmt(v, 2)).join(' '));
    svgEl.setAttribute('width', fmt(b.w, 1));
    svgEl.setAttribute('height', fmt(b.h, 1));
    svgEl.insertBefore(sv('rect', { x: b.x, y: b.y, width: b.w, height: b.h, fill: '#fff' }), g);
  }

  /* ================================================================================================================
   * Start chooser (new mode)
   * ============================================================================================================== */

  const PRESETS = [
    { key: 'blank', name: 'Blank', desc: '40 × 40 empty box', def: { w: 40, h: 40, shapes: [], ports: [] } },
    {
      key: 'equip', name: 'Equipment circle', desc: 'Round equipment body with in/out ports',
      def: {
        w: 40, h: 40, equipment: true, tagPrefix: 'E', showTag: true,
        shapes: [{ t: 'circle', cx: 20, cy: 20, r: 20, fill: 'paper' }],
        ports: [{ id: 'in', x: 0, y: 20, dir: 'W' }, { id: 'out', x: 40, y: 20, dir: 'E' }],
      },
    },
    {
      key: 'vessel', name: 'Vertical vessel', desc: 'Shell with dished heads, 4 nozzles',
      def: {
        w: 40, h: 80, equipment: true, tagPrefix: 'V', showTag: true, labelPos: 'right',
        shapes: [{ t: 'path', d: 'M0 15 A20 12 0 0 1 40 15 V65 A20 12 0 0 1 0 65 Z', fill: 'paper' },
          { t: 'line', x1: 0, y1: 15, x2: 40, y2: 15, sw: 0.75 }, { t: 'line', x1: 0, y1: 65, x2: 40, y2: 65, sw: 0.75 }],
        ports: [{ id: 'top', x: 20, y: 0, dir: 'N' }, { id: 'bottom', x: 20, y: 80, dir: 'S' }, { id: 'inlet', x: 0, y: 30, dir: 'W' }, { id: 'outlet', x: 40, y: 50, dir: 'E' }],
      },
    },
    {
      key: 'valve', name: 'Inline valve body', desc: 'Bow-tie body, in (W) / out (E)',
      def: {
        w: 40, h: 20, inline: true, tagPrefix: 'V', showTag: false,
        shapes: [{ t: 'polygon', pts: [[0, 0], [20, 10], [0, 20]], fill: 'paper' }, { t: 'polygon', pts: [[40, 0], [20, 10], [40, 20]], fill: 'paper' }],
        ports: [{ id: 'in', x: 0, y: 10, dir: 'W' }, { id: 'out', x: 40, y: 10, dir: 'E' }],
      },
    },
  ];

  function showStart(on) {
    const host = S.ui.start;
    host.hidden = !on;
    S.root.classList.toggle('dz-starting', !!on);
    if (!on) { host.textContent = ''; focusCanvas(); return; }
    host.textContent = '';
    const cards = el('div', { class: 'dz-start-cards' });
    PRESETS.forEach(p => {
      const def = SY.normalize(Object.assign({ id: 'preset.' + p.key, name: p.name }, PID.clone(p.def)));
      cards.appendChild(el('button', { type: 'button', class: 'dz-start-card', 'data-preset': p.key, onClick: () => choosePreset(p) },
        el('div', { class: 'dz-start-thumb', html: def.shapes.length ? SY.thumbnail(def, 64, { padding: 6 }) : `<div class="dz-start-blank">${PID.escapeHTML(`${def.w} × ${def.h}`)}</div>` }),
        el('div', { class: 'dz-start-name' }, p.name), el('div', { class: 'dz-start-desc' }, p.desc)));
    });
    const search = el('input', { class: 'input dz-start-search', type: 'search', placeholder: 'Search the symbol library…', spellcheck: 'false', 'aria-label': 'Search symbols' });
    const grid = el('div', { class: 'dz-start-grid' });
    const fill = () => {
      grid.textContent = '';
      const list = SY.search(search.value).filter(d => !d.missing && d.id !== PREVIEW_ID).slice(0, 240);
      if (!list.length) { grid.appendChild(el('div', { class: 'dz-empty' }, 'No symbols match.')); return; }
      list.forEach(d => grid.appendChild(el('button', { type: 'button', class: 'dz-pick', 'data-tip': d.name, 'data-symbol': d.id, onClick: () => { startFrom(d, 'copy'); showStart(false); } },
        el('span', { class: 'dz-pick-thumb', html: SY.thumbnail(d, 40, { padding: 3 }) }), el('span', { class: 'dz-pick-name truncate' }, d.name))));
    };
    search.addEventListener('input', PID.debounce ? PID.debounce(fill, 120) : fill);
    fill();
    host.append(el('div', { class: 'dz-start-inner' },
      el('div', { class: 'dz-start-head' }, el('div', { class: 'dz-start-title' }, 'Start a new component'), el('div', { class: 'dim' }, 'Pick a starting point — everything stays editable.')),
      cards,
      el('div', { class: 'dz-start-sub' }, el('span', { class: 'bold' }, 'Start from an existing symbol…'), el('span', { class: 'spacer' }), search),
      grid));
    setTimeout(() => { try { cards.firstChild.focus(); } catch (e) { /* ignore */ } }, 40);
  }

  function choosePreset(p) {
    const w = workingCopy(Object.assign({ category: MY }, PID.clone(p.def)));
    w.name = p.key === 'blank' ? '' : p.name;
    S.mode = 'new';
    loadDef(w, 'new');
    S.clean = p.key === 'blank' ? defJSON() : '';
    showStart(false);
    if (p.key === 'blank') setTab('symbol');
    if (p.key === 'blank') requestAnimationFrame(() => { const f = S && S.ui.panes.symbol.querySelector('[data-field="name"]'); if (f) f.focus(); });
  }

  /* ================================================================================================================
   * Import (image / SVG)
   * ============================================================================================================== */

  async function importImage() {
    if (!S) return;
    const file = await UI.pickFile('image/png,image/jpeg,image/gif,image/webp,image/svg+xml,.svg,.png,.jpg,.jpeg');
    if (!file || !S) return;
    try { await addImageFromFile(file); } catch (e) { console.error('[PID.Designer] image import failed:', e); UI.toast('The image could not be read.', { type: 'error' }); }
  }

  async function addImageFromFile(file, replaceId) {
    const url = await UI.readDataURL(file);
    if (!S) return null;
    if (file.size > IMG_WARN) UI.toast(`Large image (${Math.round(file.size / 1024)} KB): every project using this component stores a copy.`, { type: 'warn', timeout: 5000 });
    return addImageFromURL(url, replaceId);
  }

  function loadImageSize(url) {
    return new Promise(res => {
      const img = new Image();
      img.onload = () => res({ w: img.naturalWidth || 100, h: img.naturalHeight || 100 });
      img.onerror = () => res({ w: 100, h: 100 });
      img.src = url;
    });
  }

  async function addImageFromURL(url, replaceId) {
    const sz = await loadImageSize(url);
    if (!S) return null;
    const W = S.def.w, H = S.def.h;
    if (replaceId) {
      const old = shapeById(replaceId);
      if (!old) return null;
      const k = Math.min(old.w / sz.w, old.h / sz.h);
      change('Replace image', () => {
        const s = shapeById(replaceId);
        const nw = r4(sz.w * k), nh = r4(sz.h * k);
        Object.assign(s, { href: url, x: r4(s.x + (s.w - nw) / 2), y: r4(s.y + (s.h - nh) / 2), w: nw, h: nh });
      });
      return shapeById(replaceId);
    }
    const k = Math.min(W / sz.w, H / sz.h);
    const w = r4(sz.w * k), h = r4(sz.h * k);
    const p = addShape({ t: 'image', x: r4((W - w) / 2), y: r4((H - h) / 2), w, h, href: url }, 'Import image');
    UI.toast('Image added. Note: images do not follow the line colour.', { type: 'success' });
    return p;
  }

  async function replaceImage(id) {
    const file = await UI.pickFile('image/png,image/jpeg,image/gif,image/webp,image/svg+xml,.svg');
    if (!file || !S) return;
    try { await addImageFromFile(file, id); } catch (e) { UI.toast('The image could not be read.', { type: 'error' }); }
  }

  async function importSVGFile() {
    if (!S) return;
    const file = await UI.pickFile('.svg,image/svg+xml');
    if (!file || !S) return;
    let text;
    try { text = await UI.readText(file); } catch (e) { UI.toast('The file could not be read.', { type: 'error' }); return; }
    importSVGText(text);
  }

  function cssColor(v) {
    if (!v || v === 'none' || v === 'transparent') return 'none';
    if (/^url\(/.test(v)) return null; // gradients/patterns: unsupported
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/.exec(v);
    let hex;
    if (m) {
      if (m[4] !== undefined && parseFloat(m[4]) === 0) return 'none';
      hex = '#' + [m[1], m[2], m[3]].map(x => Math.round(+x).toString(16).padStart(2, '0')).join('');
    } else if (/^#[0-9a-f]{3}$/i.test(v)) hex = '#' + v.slice(1).split('').map(c => c + c).join('');
    else if (/^#[0-9a-f]{6}$/i.test(v)) hex = v.toLowerCase();
    else return null;
    if (hex === '#000000') return 'currentColor';
    if (hex === '#ffffff') return 'paper';
    return hex;
  }

  /** Convert an SVG document's drawable elements into primitives, fitted into the symbol box. Returns the count. */
  function importSVGText(text, opts = {}) {
    let doc;
    try { doc = new DOMParser().parseFromString(String(text || ''), 'image/svg+xml'); } catch (e) { doc = null; }
    const root = doc && doc.documentElement;
    if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length) {
      UI.toast('This is not a valid SVG file.', { type: 'error' });
      return 0;
    }
    // live copy (hidden, laid out) so getCTM / computed styles work
    const holder = document.createElement('div');
    holder.style.cssText = 'position:fixed;left:-20000px;top:0;width:800px;height:800px;opacity:0;pointer-events:none;';
    const live = document.importNode(root, true);
    if (!live.getAttribute('width')) live.setAttribute('width', '800');
    if (!live.getAttribute('height')) live.setAttribute('height', '800');
    holder.appendChild(live);
    document.body.appendChild(holder);
    const prims = [];
    let skipped = 0;
    try {
      const rootCTM = live.getScreenCTM();
      const inv = rootCTM ? G.invert([rootCTM.a, rootCTM.b, rootCTM.c, rootCTM.d, rootCTM.e, rootCTM.f]) : G.identity();
      const SKIP_IN = 'defs, clipPath, mask, symbol, marker, pattern, linearGradient, radialGradient, filter, style, title, desc, metadata';
      const all = live.querySelectorAll('*');
      for (const node of all) {
        const tag = node.localName;
        if (['g', 'svg', 'tspan', 'title', 'desc', 'metadata', 'style', 'defs', 'stop'].indexOf(tag) >= 0) continue;
        if (node.closest && node.closest(SKIP_IN)) continue;
        const cs = getComputedStyle(node);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const sc = node.getScreenCTM && node.getScreenCTM();
        if (!sc) { skipped++; continue; }
        const m = G.multiply(inv, [sc.a, sc.b, sc.c, sc.d, sc.e, sc.f]);
        const p = convertElement(node, tag, m, cs);
        if (p) prims.push(p); else skipped++;
      }
    } catch (e) {
      console.error('[PID.Designer] SVG import failed:', e);
    } finally {
      holder.remove();
    }
    if (!prims.length) { UI.toast(`Nothing to import${skipped ? ` (${skipped} unsupported element${skipped > 1 ? 's' : ''} skipped)` : ''}.`, { type: 'warn' }); return 0; }
    // fit into the box (uniform scale, centred, with a small margin)
    const b = shapesBBox(prims);
    const W = S.def.w, H = S.def.h;
    const k = b && b.w + b.h > 0 ? Math.min((W) / Math.max(b.w, 1e-6), (H) / Math.max(b.h, 1e-6)) : 1;
    const m = G.multiply(G.translate(W / 2, H / 2), G.scale(k), G.translate(-(b.x + b.w / 2), -(b.y + b.h / 2)));
    const out = prims.map(p => {
      const q = transformShape(p, m);
      if (q.sw !== undefined) q.sw = r4(PID.clamp(q.sw * k, 0.25, 6));
      return keepId(q, PID.uid('s'));
    });
    change('Import SVG', () => { out.forEach(p => S.def.shapes.push(p)); });
    setSel(out.map(p => p.__id));
    UI.toast(`Imported ${out.length} shape${out.length === 1 ? '' : 's'}${skipped ? ` · ${skipped} element${skipped > 1 ? 's' : ''} skipped` : ''}.`, { type: skipped ? 'warn' : 'success', timeout: 4000 });
    return out.length;
  }

  function convertElement(node, tag, m, cs) {
    const A = k => parseFloat(node.getAttribute(k)) || 0;
    const style = {};
    const stroke = cssColor(cs.stroke);
    const fill = cssColor(cs.fill);
    const paints = v => v !== null && v !== 'none';
    if (!paints(stroke) && !paints(fill)) return null; // draws nothing we can represent (none / gradients)
    const s = scaleOf(m);
    const swRaw = parseFloat(cs.strokeWidth);
    if (stroke && stroke !== 'currentColor') style.stroke = stroke;
    if (stroke === 'none') style.stroke = 'none';
    if (fill && fill !== 'none') style.fill = fill;
    if (stroke !== 'none' && isFinite(swRaw)) style.sw = r4(swRaw * s);
    if (cs.strokeDasharray && cs.strokeDasharray !== 'none') style.dash = cs.strokeDasharray.replace(/px/g, '').replace(/,\s*/g, ' ');
    const op = parseFloat(cs.opacity);
    if (isFinite(op) && op < 1) style.opacity = r4(op);
    let p = null;
    switch (tag) {
      case 'line': p = { t: 'line', x1: A('x1'), y1: A('y1'), x2: A('x2'), y2: A('y2') }; break;
      case 'rect': {
        const rx = A('rx') || A('ry');
        p = { t: 'rect', x: A('x'), y: A('y'), w: A('width'), h: A('height') };
        if (rx) p.rx = rx;
        if (!(p.w > 0 && p.h > 0)) return null;
        break;
      }
      case 'circle': p = { t: 'circle', cx: A('cx'), cy: A('cy'), r: A('r') }; if (!(p.r > 0)) return null; break;
      case 'ellipse': p = { t: 'ellipse', cx: A('cx'), cy: A('cy'), rx: A('rx'), ry: A('ry') }; if (!(p.rx > 0 && p.ry > 0)) return null; break;
      case 'polyline': case 'polygon': {
        const pts = parsePts(node.getAttribute('points'));
        if (pts.length < 2) return null;
        p = { t: tag, pts };
        break;
      }
      case 'path': { const d = node.getAttribute('d'); if (!d || !PID.Geom.parsePath(d).length) return null; p = { t: 'path', d }; break; }
      case 'text': {
        const str = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!str) return null;
        const size = parseFloat(cs.fontSize) || 10;
        const x = parseFloat(String(node.getAttribute('x') || '0').split(/[\s,]+/)[0]) || 0;
        const y = parseFloat(String(node.getAttribute('y') || '0').split(/[\s,]+/)[0]) || 0;
        const anchor = cs.textAnchor === 'middle' ? 'middle' : cs.textAnchor === 'end' ? 'end' : 'start';
        p = { t: 'text', x, y: y - size * 0.35, text: str, size, anchor };
        if (parseInt(cs.fontWeight, 10) >= 600 || cs.fontWeight === 'bold') p.bold = true;
        if (cs.fontStyle === 'italic') p.italic = true;
        if (fill && fill !== 'currentColor' && fill !== 'none') p.fill = fill;
        if (style.opacity) p.opacity = style.opacity;
        const q = transformShape(p, m, { textScale: s });
        return q;
      }
      case 'image': {
        const href = node.getAttribute('href') || node.getAttributeNS(PID.xlinkNS, 'href') || '';
        if (!/^data:image\//.test(href)) return null;
        p = { t: 'image', x: A('x'), y: A('y'), w: A('width'), h: A('height'), href };
        return transformShape(p, m);
      }
      default: return null;
    }
    Object.assign(p, style);
    if (p.t === 'line' || p.t === 'polyline') delete p.fill;
    const q = transformShape(p, m);
    if (q.sw !== undefined && p.sw !== undefined) q.sw = p.sw; // already scaled by the CTM above
    return q;
  }

  /* ================================================================================================================
   * Save
   * ============================================================================================================== */

  function logActivity(text, data) {
    try {
      if (PID.History && typeof PID.History.log === 'function') { Promise.resolve(PID.History.log('symbol', text, data)).catch(() => {}); return; }
      const proj = PID.app && PID.app.project;
      if (PID.Store && typeof PID.Store.addActivity === 'function' && proj && proj.id) Promise.resolve(PID.Store.addActivity(proj.id, 'symbol', text, data)).catch(() => {});
    } catch (e) { /* logging must never break saving */ }
  }

  async function save(asNew) {
    if (!S || S.saving) return null;
    if (S.op) cancelOp();
    if (S.draft) { if (S.draft.finish) S.draft.finish(); else S.draft = null; }
    // commit a field that is being edited
    const ae = document.activeElement;
    if (ae && S.root.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) ae.dispatchEvent(new Event('change', { bubbles: true }));
    const pr = problems(S.def);
    const errors = pr.filter(p => p.level === 'error');
    if (errors.length) {
      setTab('symbol');
      UI.toast(errors[0].msg + (errors.length > 1 ? ` (+${errors.length - 1} more)` : ''), { type: 'error' });
      if (!String(S.def.name || '').trim()) requestAnimationFrame(() => { const f = S && S.ui.panes.symbol.querySelector('[data-field="name"]'); if (f) f.focus(); });
      return null;
    }
    const editing = S.mode === 'edit' && !asNew && S.origId;
    const id = editing ? S.origId : `custom.${PID.uid('sym').replace(/^sym_?/, '')}`;
    const now = Date.now();
    const def = buildDef(S.def, id);
    def.createdAt = editing ? (S.def.createdAt || (S.origDef && S.origDef.createdAt) || now) : now;
    def.updatedAt = now;
    if (!def.category) def.category = MY;
    // warn when an edit drops ports that pipes in the open drawing still use
    if (editing) {
      const d = PID.app && PID.app.doc;
      const keep = new Set(def.ports.map(p => p.id));
      let broken = 0;
      if (d && d.pipes) {
        const ids = new Set(d.components().filter(c => c.symbol === id).map(c => c.id));
        d.pipes().forEach(p => { [p.from, p.to].forEach(e => { if (e && ids.has(e.item) && !keep.has(e.port)) broken++; }); });
      }
      if (broken) {
        const ok = await UI.confirm(`${broken} pipe connection${broken > 1 ? 's' : ''} in the open drawing use${broken > 1 ? '' : 's'} a port that no longer exists. Save anyway?`, { title: 'Ports removed', okLabel: 'Save anyway' });
        if (!ok || !S) return null;
      }
    }
    S.saving = true;
    let reg;
    try {
      reg = SY.registerCustom(def);
    } catch (e) {
      S.saving = false;
      console.error('[PID.Designer] register failed:', e);
      UI.toast('The component could not be registered.', { type: 'error' });
      return null;
    }
    if (!reg) { S.saving = false; UI.toast('The component could not be registered.', { type: 'error' }); return null; }
    try {
      if (PID.Store && typeof PID.Store.putLibrarySymbol === 'function') await PID.Store.putLibrarySymbol(PID.clone(reg));
    } catch (e) {
      console.error('[PID.Designer] saving to the library failed:', e);
      UI.toast('Saved for this session, but it could not be stored in the library.', { type: 'warn' });
    }
    if (!S) return reg;
    logActivity(`${editing ? 'Updated' : 'Created'} component “${def.name}”`, { symbolId: id, name: def.name, action: editing ? 'update' : 'create' });
    UI.toast(`${editing ? 'Updated' : 'Saved'} “${def.name}” in ${def.category}.`, { type: 'success' });
    S.saving = false;
    S.clean = defJSON();
    finish(reg);
    return reg;
  }

  /* ================================================================================================================
   * Library export / import
   * ============================================================================================================== */

  function libraryExport() {
    const list = SY.customAll().filter(d => d.id !== PREVIEW_ID);
    if (!list.length) { UI.toast('There are no custom components to export yet.', { type: 'warn' }); return false; }
    const data = { format: LIB_FORMAT, version: 1, exportedAt: new Date().toISOString(), app: `P&ID Designer ${PID.version || ''}`.trim(), symbols: list.map(d => PID.clone(d)) };
    UI.download('pid-components.json', JSON.stringify(data, null, 2), 'application/json');
    UI.toast(`Exported ${list.length} component${list.length === 1 ? '' : 's'}.`, { type: 'success' });
    logActivity(`Exported the component library (${list.length})`, { count: list.length });
    return true;
  }

  const sameDef = (a, b) => {
    const pick = d => JSON.stringify({ n: d.name, w: d.w, h: d.h, s: d.shapes, p: d.ports, f: (d.fields || []).map(f => f.key), c: d.category });
    return pick(a) === pick(b);
  };

  /** Import symbols from parsed JSON (library file, array of defs or a single def). Resolves {added, updated, skipped, renamed}. */
  async function importLibraryData(data) {
    let list = null;
    if (data && Array.isArray(data.symbols)) list = data.symbols;
    else if (Array.isArray(data)) list = data;
    else if (data && data.id && Array.isArray(data.shapes)) list = [data];
    if (!list) throw new Error('not a component library');
    const res = { added: 0, unchanged: 0, skipped: 0, renamed: 0, ids: [] };
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.shapes) || !raw.shapes.length) { res.skipped++; continue; }
      const def = PID.clone(raw);
      const bad = SY.validate(SY.normalize(Object.assign({}, def, { id: def.id || 'x' }))).filter(p => /unknown primitive|w\/h|not an object/.test(p));
      if (bad.length) { res.skipped++; continue; }
      let id = String(def.id || '');
      const existing = id ? SY.get(id) : null;
      if (existing && sameDef(existing, def)) { res.unchanged++; res.ids.push(id); continue; }
      if (!id || !/^custom\./.test(id) || existing) {
        id = `custom.${PID.uid('sym').replace(/^sym_?/, '')}`;
        if (existing) { res.renamed++; if (existing.name === def.name) def.name = `${def.name} (imported)`; }
      }
      def.id = id;
      def.custom = true;
      def.category = def.category || MY;
      def.updatedAt = def.updatedAt || Date.now();
      const reg = SY.registerCustom(def, { silent: true });
      if (!reg) { res.skipped++; continue; }
      try { if (PID.Store && PID.Store.putLibrarySymbol) await PID.Store.putLibrarySymbol(PID.clone(reg)); } catch (e) { console.error('[PID.Designer] store import failed:', e); }
      res.added++;
      res.ids.push(id);
    }
    if (res.added) PID.bus.emit('library:change', { action: 'import', ids: res.ids, count: res.added });
    return res;
  }

  async function libraryImport() {
    const file = await UI.pickFile('.json,application/json');
    if (!file) return null;
    let data;
    try { data = JSON.parse(await UI.readText(file)); } catch (e) { UI.toast('This file is not valid JSON.', { type: 'error' }); return null; }
    let res;
    try { res = await importLibraryData(data); } catch (e) { UI.toast('This file does not contain P&ID components.', { type: 'error' }); return null; }
    const parts = [];
    if (res.added) parts.push(`${res.added} imported`);
    if (res.renamed) parts.push(`${res.renamed} renamed to avoid id clashes`);
    if (res.unchanged) parts.push(`${res.unchanged} already in the library`);
    if (res.skipped) parts.push(`${res.skipped} invalid skipped`);
    UI.toast(`Components: ${parts.join(' · ') || 'nothing to import'}.`, { type: res.added ? 'success' : 'warn', timeout: 4500 });
    if (res.added) logActivity(`Imported ${res.added} component${res.added === 1 ? '' : 's'} from ${file.name}`, { count: res.added, file: file.name });
    return res;
  }

  /* ================================================================================================================
   * Commands / init
   * ============================================================================================================== */

  function selectedComponentSymbol() {
    try {
      const E = PID.Editor;
      const items = E && typeof E.selectedItems === 'function' ? E.selectedItems() : [];
      const c = items.find(it => it && it.type === 'component');
      if (!c) return null;
      const d = PID.app && PID.app.doc;
      return d && d.symbolDef ? d.symbolDef(c) : SY.get(c.symbol);
    } catch (e) { return null; }
  }

  function editSymbol(args) {
    const a = args && typeof args === 'object' ? args : {};
    const id = a.symbolId || a.id || (typeof args === 'string' ? args : null);
    let def = id ? (SY.get(id) || (PID.app && PID.app.doc && PID.app.doc.symbolDef ? PID.app.doc.symbolDef(id) : null)) : selectedComponentSymbol();
    if (!def || def.missing) { UI.toast(id ? 'That symbol is not available.' : 'Select a component first.', { type: 'warn' }); return null; }
    const mode = a.mode === 'copy' || !def.custom ? 'copy' : 'edit';
    return open(def, { mode });
  }

  let inited = false;
  function init() {
    if (inited) return;
    inited = true;
    for (const k in EXTRA_ICONS) if (!UI.hasIcon || !UI.hasIcon(k)) UI.registerIcon && UI.registerIcon(k, EXTRA_ICONS[k]);
    const C = PID.Commands;
    if (!C || typeof C.register !== 'function') return;
    C.register('tools.designer', { label: 'Component designer…', icon: 'pen-tool', group: 'tools', shortcut: 'Ctrl+Shift+D', run: () => open(null, { mode: 'new' }), enabled: () => !S });
    C.register('tools.editSymbol', {
      label: 'Edit symbol in Designer…', icon: 'edit', group: 'tools', run: args => editSymbol(args),
      // enabled() gets no args: callers pass {symbolId} only for a selected component (editor context menu), so the
      // selection decides; palette/properties call PID.Designer.open directly
      enabled: () => { if (S) return false; const d = selectedComponentSymbol(); return !!d && !d.missing; },
    });
    C.register('tools.libraryExport', { label: 'Export component library…', icon: 'download', group: 'tools', run: () => libraryExport(), enabled: () => SY.customAll().length > 0 });
    C.register('tools.libraryImport', { label: 'Import component library…', icon: 'upload', group: 'tools', run: () => libraryImport() });
  }

  // icons are needed even before init (e.g. a test page that opens the designer directly)
  for (const k in EXTRA_ICONS) if (UI.registerIcon && !(UI.hasIcon && UI.hasIcon(k))) UI.registerIcon(k, EXTRA_ICONS[k]);

  PID.Designer = {
    init,
    open,
    isOpen: () => !!S,
    close: () => (S ? requestClose() : Promise.resolve()),
    save: asNew => (S ? save(!!asNew) : Promise.resolve(null)),
    libraryExport,
    libraryImport,
    importLibraryData,
    importSVGText: text => (S ? importSVGText(text) : 0),
    addImageFromURL: url => (S ? addImageFromURL(url) : Promise.resolve(null)),
    /** Test/automation hook: a read-only snapshot of the session state. */
    _state: () => (S ? { mode: S.mode, origId: S.origId, def: buildDef(S.def, S.origId || ''), sel: S.sel.slice(), tool: S.tool, view: Object.assign({}, S.view), undo: S.undo.length, redo: S.redo.length, dirty: isDirty(), problems: problems(S.def) } : null),
    transformShape,
  };
})(window.PID);
