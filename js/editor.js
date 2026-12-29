/* P&ID Designer — editor.js
 * The drawing canvas: SVG viewport (pan / zoom), sheet grid, selection + overlay, the select / pan / place / text /
 * shape tools, move / scale / label drag with grid, port magnet and alignment snapping, keyboard nudges, clipboard,
 * context menu, inline text editors, find, and every [editor] command of ARCHITECTURE.md §2.5. See §6.
 *
 * Pipe drawing and pipe editing live in pipes.js (PID.Pipes); every call into it is guarded and has a small local
 * fallback so the editor stays usable on its own.
 *
 * Coordinates: "client" = viewport CSS px (event.clientX), "local" = px relative to the canvas' top-left corner,
 * "world" = drawing units. local = world * zoom + (view.x, view.y).
 */
(function (PID) {
  'use strict';

  const S = PID.svg;
  const G = PID.Geom;
  const UI = PID.UI;
  const C = PID.Commands;
  const bus = PID.bus;

  /* ================================================================================================================
   * Constants & state
   * ============================================================================================================== */

  const ZOOM_MIN = 0.05;
  const ZOOM_MAX = 8;
  const ZOOM_STEP = 1.25;          // zoom in / out factor (keyboard, buttons)
  const FIT_MARGIN = 28;           // screen px around the paper on zoom-to-fit
  const DRAG_PX = 3;               // press -> drag threshold (screen px); touch uses DRAG_PX_TOUCH
  const DRAG_PX_TOUCH = 8;
  const HOLD_MS = 450;             // press and hold this long (nearly) still: switch to the Hand (pan) tool
  const HOLD_FRAME_MS = 50;        // the hold is timed in drawn frames; a slow frame counts as this at most
  const HOLD_SLOP = 8;             // a held mouse may wobble this far (screen px); touch uses HOLD_SLOP_TOUCH
  const HOLD_SLOP_TOUCH = 14;
  const MAGNET_PX = 8;             // port / free pipe end magnet radius (screen px)
  const ALIGN_PX = 6;              // smart alignment guides (screen px)
  const PORT_SNAP_PX = 10;         // Editor.snap(): port radius
  const PIPE_SNAP_PX = 8;          // Editor.snap(): pipe segment radius
  const INLINE_PX = 12;            // inline insertion: max distance of the ghost to a pipe segment
  const NUDGE_COMMIT_MS = 400;
  const PASTE_OFFSET = 20;
  const CLIP_KEY = 'pid.clipboard';
  const SCALE_STEP = 0.25;
  const SCALE_MIN = 0.25;
  const SCALE_MAX = 8;
  const MIME = 'application/x-pid-symbol';
  const OVERLAY_KEYS = ['find', 'hover', 'selection', 'guides', 'handles', 'ports', 'marquee', 'ghost'];
  const EPS = 1e-6;

  const st = {
    inited: false,
    doc: null,
    wrap: null, svg: null, defs: null, viewport: null, html: null,
    layers: { sheet: null, grid: null, items: null, overlay: null },
    overlays: new Map(),
    renderer: null, sheetLive: false, fallbackPaper: null,
    view: { x: 0, y: 0, zoom: 1 },
    size: { w: 0, h: 0 },
    needFit: true,
    tools: new Map(), toolName: null, tool: null, toolOpts: {},
    selection: [],
    hoverId: null,
    gesture: null,
    pointers: new Map(), pinch: null, hold: null, handBadge: null,
    pendingMove: null, moveRaf: 0, overlayRaf: 0, gridRaf: 0, cursorRaf: 0,
    lastClient: null, pointerInside: false,
    spaceDown: false,
    clipboard: null, pasteCount: 0, pasteStamp: 0,
    nudge: { timer: null, label: '' },
    editor: null,
    find: null,
    lineType: null,
    dragSymbol: null,
    lastJumpMode: 'arc',
    lastOverlayZoom: 0,
    offs: [],
  };

  /* ================================================================================================================
   * Small helpers
   * ============================================================================================================== */

  const doc = () => st.doc;
  const settings = () => (st.doc ? st.doc.settings : PID.Model.defaultSettings());
  const gridSize = () => (+settings().gridSize > 0 ? +settings().gridSize : 10);
  const snapOn = alt => !!settings().snap && !alt;
  const px = n => n / (st.view.zoom || 1);
  const clean = v => Math.round(v * 1e6) / 1e6;
  const plural = (n, w, pl) => `${n} ${n === 1 ? w : (pl || w + 's')}`;
  const uniq = arr => Array.from(new Set(arr));
  const f = PID.fmt;

  function safe(fn, fallback) {
    try { return fn(); } catch (e) { console.error('[PID.Editor]', e); return fallback; }
  }
  /** A PID.Pipes function bound to the module, or null when pipes.js does not provide it. */
  function pipesFn(name) {
    const P = PID.Pipes;
    return P && typeof P[name] === 'function' ? P[name].bind(P) : null;
  }
  function toast(msg, type = 'info', opts = {}) {
    if (UI && UI.toast) UI.toast(msg, Object.assign({ type }, opts));
  }
  function defOf(it) { return st.doc ? st.doc.symbolDef(it) : (PID.Symbols.get(it.symbol) || PID.Symbols.missing(it.symbol)); }
  const typeNames = { pipe: 'line', text: 'text', block: 'block' };
  /** Short human label of an item for history entries: 'P-101', 'Gate Valve', 'line 2"-P-101', 'rectangle'. */
  function itemLabel(it) {
    if (!it) return 'item';
    switch (it.type) {
      case 'component': return it.tag || defOf(it).name || 'component';
      case 'pipe': return it.lineNo ? `line ${it.lineNo}` : 'line';
      case 'shape': return { rect: 'rectangle', ellipse: 'ellipse', line: 'line' }[it.shape] || 'shape';
      case 'block': return it.kind === 'equipmentTable' ? 'equipment table' : 'note';
      default: return typeNames[it.type] || 'item';
    }
  }
  /** 'V-101' for one item, '3 items' for several. */
  function labelFor(items) {
    if (items.length === 1) return itemLabel(items[0]);
    return plural(items.length, 'item');
  }

  /* ================================================================================================================
   * Canvas construction
   * ============================================================================================================== */

  function buildCanvas() {
    const wrap = document.getElementById('canvas-wrap');
    if (!wrap) throw new Error('PID.Editor: #canvas-wrap not found');
    st.wrap = wrap;
    st.html = document.getElementById('canvas-html-overlay');
    if (!st.html) {
      st.html = UI.el('div', { id: 'canvas-html-overlay' });
      wrap.parentNode.appendChild(st.html);
    }
    // a fallback viewer or an earlier editor may have left an svg behind
    Array.from(wrap.querySelectorAll('svg')).forEach(s => s.remove());
    Array.from(wrap.querySelectorAll('.fallback-note')).forEach(s => s.remove());

    const svg = S('svg', {
      id: 'canvas', class: 'pid-canvas tool-select', width: '100%', height: '100%', tabindex: '0',
      role: 'application', 'aria-label': 'Drawing sheet', 'aria-roledescription': 'drawing canvas',
    });
    st.defs = S('defs');
    st.viewport = S('g', { id: 'viewport' });
    st.layers.sheet = S('g', { id: 'layer-sheet' });
    st.layers.grid = S('g', { id: 'layer-grid', 'aria-hidden': 'true' });
    st.layers.items = S('g', { id: 'layer-items' });
    st.layers.overlay = S('g', { id: 'layer-overlay', 'aria-hidden': 'true' });
    st.gridMinor = S('path', { class: 'grid-minor', d: '', fill: 'none', 'vector-effect': 'non-scaling-stroke', 'stroke-width': 1, 'shape-rendering': 'crispEdges' });
    st.gridMajor = S('path', { class: 'grid-major', d: '', fill: 'none', 'vector-effect': 'non-scaling-stroke', 'stroke-width': 1, 'shape-rendering': 'crispEdges' });
    st.layers.grid.append(st.gridMinor, st.gridMajor);
    st.viewport.append(st.layers.sheet, st.layers.grid, st.layers.items, st.layers.overlay);
    svg.append(st.defs, st.viewport);
    wrap.appendChild(svg);
    st.svg = svg;
    st.overlays.clear();
    OVERLAY_KEYS.forEach(k => overlayLayer(k));
  }

  /** Named sub-layer of the overlay (created on demand, kept in a stable order). The owner clears it. */
  function overlayLayer(key) {
    key = String(key || 'misc');
    let g = st.overlays.get(key);
    if (g && g.isConnected) return g;
    g = S('g', { class: `ov ov-${key.replace(/[^\w-]/g, '_')}`, 'data-key': key });
    // standard layers keep their order; custom layers (pipes.js ...) go below the marquee / ghost
    const std = OVERLAY_KEYS.indexOf(key);
    let before = null;
    if (std >= 0) {
      for (let i = std + 1; i < OVERLAY_KEYS.length && !before; i++) {
        const n = st.overlays.get(OVERLAY_KEYS[i]);
        if (n && n.isConnected) before = n;
      }
    } else {
      before = st.overlays.get('marquee') || null;
    }
    st.layers.overlay.insertBefore(g, before && before.parentNode === st.layers.overlay ? before : null);
    st.overlays.set(key, g);
    return g;
  }
  const clearLayer = g => { while (g && g.firstChild) g.removeChild(g.firstChild); };
  const ov = key => overlayLayer(key);

  /* ================================================================================================================
   * View: pan / zoom / coordinate transforms
   * ============================================================================================================== */

  function canvasRect() {
    return st.svg ? st.svg.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
  }
  function clientToLocal(cx, cy) {
    const r = canvasRect();
    return { x: cx - r.left, y: cy - r.top };
  }
  function localToWorld(lx, ly) {
    const v = st.view;
    return { x: (lx - v.x) / v.zoom, y: (ly - v.y) / v.zoom };
  }
  function worldToLocal(x, y) {
    const v = st.view;
    return { x: x * v.zoom + v.x, y: y * v.zoom + v.y };
  }
  /** Client (viewport) coordinates -> world. Accepts (x, y) or ({x, y}). */
  function screenToWorld(cx, cy) {
    if (cx && typeof cx === 'object') { cy = cx.y; cx = cx.x; }
    const l = clientToLocal(+cx || 0, +cy || 0);
    return localToWorld(l.x, l.y);
  }
  /** World -> client (viewport) coordinates. */
  function worldToScreen(x, y) {
    if (x && typeof x === 'object') { y = x.y; x = x.x; }
    const r = canvasRect();
    const l = worldToLocal(+x || 0, +y || 0);
    return { x: l.x + r.left, y: l.y + r.top };
  }
  /** Visible world rectangle. */
  function visibleBounds() {
    const v = st.view;
    return { x: -v.x / v.zoom, y: -v.y / v.zoom, w: st.size.w / v.zoom, h: st.size.h / v.zoom };
  }
  function viewCentre() {
    const b = visibleBounds();
    return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  }
  function measure() {
    const r = canvasRect();
    st.size = { w: Math.round(r.width), h: Math.round(r.height) };
    return st.size;
  }

  function applyView() {
    const v = st.view;
    st.viewport.setAttribute('transform', `matrix(${f(v.zoom, 6)} 0 0 ${f(v.zoom, 6)} ${f(v.x, 3)} ${f(v.y, 3)})`);
    scheduleGrid();
    if (Math.abs(st.lastOverlayZoom - v.zoom) > 1e-9) redrawOverlay(); // handles keep a constant screen size
    if (st.gesture && typeof st.gesture.redraw === 'function') safe(() => st.gesture.redraw());
    positionEditor();
    bus.emit('view:change', { x: v.x, y: v.y, zoom: v.zoom });
  }

  /** Zoom to z keeping the point under clientPt (default: canvas centre) fixed. */
  function zoomTo(z, clientPt) {
    if (!st.svg) return;
    z = PID.clamp(+z || 1, ZOOM_MIN, ZOOM_MAX);
    const r = canvasRect();
    const l = clientPt && isFinite(clientPt.x) ? { x: clientPt.x - r.left, y: clientPt.y - r.top } : { x: r.width / 2, y: r.height / 2 };
    const w = localToWorld(l.x, l.y);
    st.view.zoom = z;
    st.view.x = l.x - w.x * z;
    st.view.y = l.y - w.y * z;
    applyView();
  }
  function zoomBy(factor, clientPt) { zoomTo(st.view.zoom * (+factor || 1), clientPt); }
  function panBy(dx, dy) {
    if (!dx && !dy) return;
    st.view.x += +dx || 0;
    st.view.y += +dy || 0;
    applyView();
  }
  /** Fit a world box into the canvas with `margin` screen px around it. */
  function fitBox(box, opts = {}) {
    if (!box || !st.svg) return;
    const { w, h } = st.size.w ? st.size : measure();
    if (!w || !h) { st.needFit = true; return; }
    const margin = opts.margin !== undefined ? opts.margin : FIT_MARGIN;
    const bw = Math.max(box.w, 1), bh = Math.max(box.h, 1);
    const z = PID.clamp(Math.min((w - 2 * margin) / bw, (h - 2 * margin) / bh), ZOOM_MIN, opts.maxZoom || ZOOM_MAX);
    st.view.zoom = z;
    st.view.x = w / 2 - (box.x + bw / 2) * z;
    st.view.y = h / 2 - (box.y + bh / 2) * z;
    applyView();
  }
  /** Fit the paper (and any items lying outside it). */
  function zoomFit() {
    if (!st.doc) return;
    measure();
    if (!st.size.w || !st.size.h) { st.needFit = true; return; }
    st.needFit = false;
    const sh = st.doc.sheet;
    let box = { x: 0, y: 0, w: +sh.width || 1587, h: +sh.height || 1123 };
    const b = safe(() => PID.LayerLib.visibleBounds(st.doc, { label: false }), null);
    if (b) box = G.unionBox(box, b);
    fitBox(box);
    st.fitSig = viewSig(); // the view stays 'fitted' until the user zooms or pans (see onResize)
  }
  const viewSig = () => `${Math.round(st.view.x * 100)}|${Math.round(st.view.y * 100)}|${Math.round(st.view.zoom * 1e5)}`;
  function zoom100() { zoomTo(1); }
  function zoomSelection() {
    const box = selectionBounds();
    if (!box) return;
    fitBox(G.expandBox(box, 10), { margin: 48, maxZoom: 2 });
  }
  /** Pan just enough to bring a world box into view (keeps zoom; zooms out when the box is larger than the view). */
  function revealBox(box) {
    if (!box) return;
    const vb = visibleBounds();
    const pad = px(40);
    if (box.w > vb.w - 2 * pad || box.h > vb.h - 2 * pad) { fitBox(G.expandBox(box, 10), { margin: 48, maxZoom: st.view.zoom }); return; }
    let dx = 0, dy = 0;
    if (box.x < vb.x + pad) dx = vb.x + pad - box.x; else if (box.x + box.w > vb.x + vb.w - pad) dx = vb.x + vb.w - pad - box.x - box.w;
    if (box.y < vb.y + pad) dy = vb.y + pad - box.y; else if (box.y + box.h > vb.y + vb.h - pad) dy = vb.y + vb.h - pad - box.y - box.h;
    if (dx || dy) panBy(dx * st.view.zoom, dy * st.view.zoom);
  }

  function onResize() {
    if (!st.svg) return;
    const old = st.size;
    const now = measure();
    if (!now.w || !now.h) return;
    if (st.needFit) { zoomFit(); return; }
    // still showing the fitted view (nothing zoomed or panned since): fit again to the new size
    if (st.fitSig && st.fitSig === viewSig() && old.w && old.h && (old.w !== now.w || old.h !== now.h)) { zoomFit(); return; }
    if (old.w && old.h && (old.w !== now.w || old.h !== now.h)) {
      // keep the world point at the centre of the canvas where it was
      st.view.x += (now.w - old.w) / 2;
      st.view.y += (now.h - old.h) / 2;
    }
    applyView();
  }

  /* ================================================================================================================
   * Grid (minor every gridSize, major every 5 — drawn only over the visible part of the paper)
   * ============================================================================================================== */

  function scheduleGrid() {
    if (st.gridRaf) return;
    st.gridRaf = requestAnimationFrame(drawGrid);
  }
  function drawGrid() {
    st.gridRaf = 0;
    if (!st.svg || !st.doc) return;
    const s = settings();
    const sh = st.doc.sheet;
    const vis = visibleBounds();
    const x0 = Math.max(0, vis.x), y0 = Math.max(0, vis.y);
    const x1 = Math.min(+sh.width || 0, vis.x + vis.w), y1 = Math.min(+sh.height || 0, vis.y + vis.h);
    const show = s.showGrid !== false && st.size.w > 0 && x1 > x0 && y1 > y0;
    st.layers.grid.style.display = show ? '' : 'none';
    if (!show) return;
    const gs = gridSize(), z = st.view.zoom;
    const showMinor = z >= 0.5 && gs * z >= 4;
    const showMajor = gs * 5 * z >= 6;
    let minor = '', major = '';
    const add = (isMajor, seg) => { if (isMajor) { if (showMajor) major += seg; } else if (showMinor) minor += seg; };
    if (showMinor || showMajor) {
      const step = showMinor ? 1 : 5;
      for (let i = Math.ceil(x0 / gs / step) * step; i * gs <= x1 + EPS; i += step) add(i % 5 === 0, `M${f(i * gs)} ${f(y0)}V${f(y1)}`);
      for (let j = Math.ceil(y0 / gs / step) * step; j * gs <= y1 + EPS; j += step) add(j % 5 === 0, `M${f(x0)} ${f(j * gs)}H${f(x1)}`);
    }
    st.gridMinor.setAttribute('d', minor);
    st.gridMajor.setAttribute('d', major);
  }

  /* ================================================================================================================
   * Renderers (items + sheet) and the fallback paper
   * ============================================================================================================== */

  function attachRenderers() {
    st.renderer = PID.Render.attach(st.layers.items, st.doc);
    st.sheetLive = false;
    if (PID.Sheet && typeof PID.Sheet.attach === 'function') {
      try { PID.Sheet.attach(st.layers.sheet, st.doc); st.sheetLive = true; } catch (e) {
        console.error('[PID.Editor] PID.Sheet.attach failed — drawing a plain paper instead:', e);
      }
    }
    if (!st.sheetLive) drawFallbackPaper();
  }
  /** Plain paper rectangle used when sheet.js is missing (the sheet frame/title block are sheet.js' job). */
  function drawFallbackPaper() {
    if (st.sheetLive || !st.doc) return;
    const sh = st.doc.sheet;
    if (!st.fallbackPaper || !st.fallbackPaper.isConnected) {
      clearLayer(st.layers.sheet);
      st.fallbackPaper = S('rect', { class: 'paper paper-fallback', x: 0, y: 0 });
      st.layers.sheet.appendChild(st.fallbackPaper);
    }
    st.fallbackPaper.setAttribute('width', f(+sh.width || 1587));
    st.fallbackPaper.setAttribute('height', f(+sh.height || 1123));
  }

  /* ================================================================================================================
   * Selection
   * ============================================================================================================== */

  const elementFor = id => (st.renderer ? st.renderer.elementFor(id) : null) || (PID.Render.elementFor ? PID.Render.elementFor(id) : null);
  const isSelected = id => st.selection.indexOf(id) >= 0;
  function selectedItems() {
    if (!st.doc) return [];
    return st.selection.map(id => st.doc.get(id)).filter(Boolean);
  }
  /** On a hidden layer (js/layers-lib.js): not drawn, so it cannot be picked, snapped to or found. */
  const isHidden = it => PID.LayerLib.isHidden(it, st.doc);
  function movableSelection() { return selectedItems().filter(it => !PID.isLocked(it, st.doc)); }

  /** select(ids, {add, toggle}) — replaces the selection unless add/toggle. Unknown ids are ignored. */
  function select(ids, opts = {}) {
    if (!st.doc) return;
    const list = (Array.isArray(ids) ? ids : [ids]).map(x => (x && typeof x === 'object' ? x.id : x)).filter(id => id && st.doc.has(id));
    let next;
    if (opts.toggle) {
      next = st.selection.slice();
      for (const id of list) {
        const i = next.indexOf(id);
        if (i >= 0) next.splice(i, 1); else next.push(id);
      }
    } else if (opts.add) {
      next = uniq(st.selection.concat(list));
    } else {
      next = uniq(list);
    }
    setSelection(next);
    if (list.length && PID.Layers && list.every(id => isHidden(st.doc.get(id)))) PID.Layers.tellHidden(); // a jump to something not drawn
  }
  function clearSelection() { setSelection([]); }

  function setSelection(next, opts = {}) {
    next = next.filter(id => !isHidden(st.doc.get(id)));
    const prev = st.selection;
    const same = prev.length === next.length && prev.every((id, i) => id === next[i]);
    if (same && !opts.force) return;
    for (const id of prev) if (next.indexOf(id) < 0) { const el = elementFor(id); if (el) el.classList.remove('selected'); }
    for (const id of next) { const el = elementFor(id); if (el) el.classList.add('selected'); }
    st.selection = next;
    redrawOverlay();
    if (!same) bus.emit('selection:change', next.slice());
  }
  /** Drop ids that no longer exist (after remove / reset). */
  function pruneSelection() {
    if (!st.doc) return;
    const next = st.selection.filter(id => st.doc.has(id) && !isHidden(st.doc.get(id)));
    if (next.length !== st.selection.length) setSelection(next);
  }
  function reapplyClasses() {
    for (const id of st.selection) { const el = elementFor(id); if (el) el.classList.add('selected'); }
    if (st.editor && st.editor.id) { const el = elementFor(st.editor.id); if (el) el.classList.add('editing'); }
  }

  /* ================================================================================================================
   * Bounds
   * ============================================================================================================== */

  /** World bbox of an item. Components: the symbol box (label excluded unless opts.label). */
  function itemBox(it, opts = {}) {
    if (!it) return null;
    if (it.type === 'component') {
      const b = PID.Symbols.bboxWorld(it, defOf(it));
      if (!opts.label) return b;
      const L = PID.Model.componentLabel(it, defOf(it));
      return L ? G.unionBox(b, L.box) : b;
    }
    if (it.type === 'text' || it.type === 'block') {
      const r = PID.Render.bbox ? PID.Render.bbox(it.id) : null;
      if (r && (r.w || r.h)) return r;
    }
    return st.doc.itemBounds(it, { label: !!opts.label });
  }
  function unionBounds(items, opts) {
    let b = null;
    for (const it of items) b = G.unionBox(b, itemBox(it, opts));
    return b;
  }
  function selectionBounds() { return unionBounds(selectedItems(), { label: true }); }
  const boxCentre = b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

  /* ================================================================================================================
   * Overlay: hover, selection boxes, handles, ports
   * ============================================================================================================== */

  function scheduleOverlay() {
    if (st.overlayRaf) return;
    st.overlayRaf = requestAnimationFrame(() => { st.overlayRaf = 0; redrawOverlay(); });
  }

  function redrawOverlay() {
    if (st.overlayRaf) { cancelAnimationFrame(st.overlayRaf); st.overlayRaf = 0; }
    if (!st.inited || !st.doc) return;
    st.lastOverlayZoom = st.view.zoom;
    safe(drawHover);
    safe(drawSelection);
    safe(drawHandles);
    safe(drawPortsLayer);
    if (st.find) safe(drawFindMarks);
  }

  function polyPathD(pts) { return pts.map((p, i) => `${i ? 'L' : 'M'}${f(p[0])} ${f(p[1])}`).join(''); }

  /** Outline of one item: a halo along pipes / annotation lines, a box otherwise. */
  function outlineFor(it, cls) {
    if (it.type === 'pipe' || (it.type === 'shape' && it.shape === 'line')) {
      const pts = it.type === 'pipe' ? it.points : [[it.x, it.y], [it.x + it.w, it.y + it.h]];
      return S('path', { class: `${cls}-path`, d: polyPathD(pts), fill: 'none', 'stroke-width': px(it.type === 'pipe' ? 7 : 6), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    }
    const b = G.expandBox(itemBox(it), px(it.type === 'component' ? 3 : 4));
    if (!b) return null;
    return S('rect', { class: `${cls}-box`, x: b.x, y: b.y, width: b.w, height: b.h, fill: 'none', 'stroke-width': px(1.25), 'stroke-dasharray': cls === 'sel' ? `${f(px(4))} ${f(px(3))}` : null });
  }

  function drawHover() {
    const g = ov('hover');
    clearLayer(g);
    const id = st.hoverId, it = id && st.doc.get(id);
    if (id && (!it || isHidden(it))) { st.hoverId = null; return; } // gone, or its layer was hidden under the pointer
    if (!id || st.gesture || isSelected(id) || st.toolName !== 'select') return;
    const el = outlineFor(it, 'hover');
    if (el) g.appendChild(el);
  }

  function drawSelection() {
    const g = ov('selection');
    clearLayer(g);
    const items = selectedItems();
    for (const it of items) {
      const el = outlineFor(it, 'sel');
      if (!el) continue;
      if (PID.isLocked(it, st.doc)) el.classList.add('locked');
      g.appendChild(el);
      if (PID.isLocked(it, st.doc) && el.tagName === 'rect') g.appendChild(lockBadge(+el.getAttribute('x') + +el.getAttribute('width'), +el.getAttribute('y')));
      if (it.type === 'component' && items.length === 1) {
        // the label is draggable when the component is selected: show its extent
        const L = PID.Model.componentLabel(it, defOf(it));
        if (L) {
          const b = G.expandBox(L.box, px(2));
          g.appendChild(S('rect', { class: 'sel-label', x: b.x, y: b.y, width: b.w, height: b.h, fill: 'none', 'stroke-width': px(1), 'stroke-dasharray': `${f(px(2))} ${f(px(2))}` }));
        }
      }
    }
  }
  function lockBadge(x, y) {
    const s = px(11);
    const g = S('g', { class: 'lock-badge', transform: `translate(${f(x - s * 0.2)} ${f(y - s * 0.8)}) scale(${f(s / 24)})` });
    g.appendChild(S('rect', { x: 2, y: 2, width: 20, height: 20, rx: 5, class: 'lock-badge-bg' }));
    g.appendChild(S('rect', { x: 7, y: 11, width: 10, height: 7.5, rx: 1.5, class: 'lock-badge-fg' }));
    g.appendChild(S('path', { d: 'M9.2 11V8.8a2.8 2.8 0 0 1 5.6 0V11', fill: 'none', class: 'lock-badge-stroke' }));
    return g;
  }

  function handleRect(x, y, key, itemId, extraCls) {
    const s = px(8);
    return S('rect', {
      class: `handle${extraCls ? ' ' + extraCls : ''}`, x: x - s / 2, y: y - s / 2, width: s, height: s, rx: px(1.5),
      'stroke-width': px(1.25), 'data-handle': key, 'data-item': itemId,
    });
  }

  function drawHandles() {
    const g = ov('handles');
    clearLayer(g);
    if (st.toolName !== 'select' && st.toolName !== 'pan') return;
    const items = selectedItems();
    if (items.length !== 1) return;
    const it = items[0];
    if (it.type === 'pipe') {
      if (PID.isLocked(it, st.doc)) return;
      const draw = pipesFn('drawHandles');
      if (draw) { safe(() => draw(g, it)); return; }
      it.points.forEach((p, i) => g.appendChild(handleRect(p[0], p[1], `v:${i}`, it.id, 'vertex')));
      return;
    }
    if (PID.isLocked(it, st.doc)) return;
    if (it.type === 'shape' && it.shape === 'line') {
      g.appendChild(handleRect(it.x, it.y, 'lend:0', it.id, 'endpoint'));
      g.appendChild(handleRect(it.x + it.w, it.y + it.h, 'lend:1', it.id, 'endpoint'));
      return;
    }
    if (it.type !== 'component' && it.type !== 'shape' && it.type !== 'block') return;
    const b = G.expandBox(itemBox(it), px(it.type === 'component' ? 3 : 4));
    if (!b) return;
    const corners = { nw: [b.x, b.y], ne: [b.x + b.w, b.y], se: [b.x + b.w, b.y + b.h], sw: [b.x, b.y + b.h] };
    for (const k in corners) g.appendChild(handleRect(corners[k][0], corners[k][1], `scale:${k}`, it.id, `corner corner-${k}`));
  }

  /** Port markers of the hovered component and of a single selected component (select tool only). */
  function drawPortsLayer() {
    const g = ov('ports');
    clearLayer(g);
    if (st.toolName !== 'select' || st.gesture) return;
    const ids = [];
    const sel = selectedItems();
    if (sel.length === 1 && sel[0].type === 'component') ids.push(sel[0].id);
    if (st.hoverId && ids.indexOf(st.hoverId) < 0) {
      const h = st.doc.get(st.hoverId);
      if (h && h.type === 'component') ids.push(h.id);
    }
    ids.forEach(id => drawPorts(g, id));
  }
  /** Draw the port markers of a component into `layer` (public: pipes.js may reuse it). */
  function drawPorts(layer, id, opts = {}) {
    const it = st.doc && st.doc.get(id);
    if (!it || it.type !== 'component') return;
    const connected = new Set();
    for (const p of st.doc.connectedPipes(id)) {
      if (p.from && p.from.item === id) connected.add(p.from.port);
      if (p.to && p.to.item === id) connected.add(p.to.port);
    }
    for (const p of PID.Symbols.portsWorld(it, defOf(it))) {
      const m = S('g', { class: `port-marker${connected.has(p.id) ? ' connected' : ''}${opts.hot === p.id ? ' hot' : ''}`, 'data-port': p.id, 'data-item': id });
      m.appendChild(S('circle', { class: 'port-hit', cx: p.x, cy: p.y, r: px(8) }));
      m.appendChild(S('circle', { class: 'port-dot', cx: p.x, cy: p.y, r: px(3.5), 'stroke-width': px(1.25) }));
      layer.appendChild(m);
    }
  }

  function setHover(id) {
    if (id === st.hoverId) return;
    st.hoverId = id;
    scheduleOverlay();
  }

  /* ================================================================================================================
   * Hit testing & snapping
   * ============================================================================================================== */

  /** Classify a DOM element under the pointer: {kind:'handle'|'port'|'label'|'item'|'canvas', id?, item?, handle?, port?, el?} */
  function classify(el) {
    if (!el || !el.closest || !st.svg || !st.svg.contains(el)) return { kind: el && st.html && st.html.contains(el) ? 'html' : 'canvas' };
    const ovl = st.layers.overlay;
    const h = el.closest('[data-handle]');
    if (h && ovl.contains(h)) {
      const id = h.getAttribute('data-item') || (st.selection.length === 1 ? st.selection[0] : null);
      return { kind: 'handle', handle: h.getAttribute('data-handle'), id, item: id ? st.doc.get(id) : null, el: h };
    }
    const p = el.closest('[data-port]');
    if (p && ovl.contains(p)) {
      const id = p.getAttribute('data-item');
      return { kind: 'port', port: p.getAttribute('data-port'), id, item: st.doc.get(id), el: p };
    }
    const g = el.closest('[data-id]');
    if (g && st.layers.items.contains(g)) {
      const id = g.getAttribute('data-id');
      const item = st.doc.get(id);
      if (item) {
        const lab = el.closest('[data-role="label"]');
        if (lab && g.contains(lab)) return { kind: 'label', id, item, el: lab };
        return { kind: 'item', id, item, el: g };
      }
    }
    return { kind: 'canvas' };
  }
  /** What is under a client point. */
  function hitTest(clientX, clientY) {
    return classify(document.elementFromPoint(clientX, clientY));
  }

  /** Snap a world point: ports (opts.ports, default true), pipe segments (opts.pipes) and the grid (unless opts.grid
   *  === false, snapping is off or opts.alt). Returns {x, y, port?: {item, port, x, y, dir}, pipe?: {id, seg, x, y}}.
   *  opts.exclude: ids to ignore. */
  function snap(pt, opts = {}) {
    const p = { x: +pt.x || 0, y: +pt.y || 0 };
    const d = st.doc;
    const exclude = new Set(opts.exclude || []);
    if (d && opts.ports !== false) {
      const r = px(opts.portRadius || PORT_SNAP_PX);
      let best = null;
      for (const it of d.items) {
        if (it.type !== 'component' || exclude.has(it.id) || isHidden(it)) continue;
        const b = PID.Symbols.bboxWorld(it, defOf(it));
        if (p.x < b.x - r || p.x > b.x + b.w + r || p.y < b.y - r || p.y > b.y + b.h + r) continue;
        for (const q of PID.Symbols.portsWorld(it, defOf(it))) {
          const dd = Math.hypot(q.x - p.x, q.y - p.y);
          if (dd <= r && (!best || dd < best.d)) best = { d: dd, port: { item: it.id, port: q.id, x: q.x, y: q.y, dir: q.dir, kind: q.kind } };
        }
      }
      if (best) return { x: best.port.x, y: best.port.y, port: best.port };
    }
    const gridOn = opts.grid !== false && snapOn(opts.alt);
    if (d && opts.pipes) {
      const r = px(opts.pipeRadius || PIPE_SNAP_PX);
      let best = null;
      for (const it of d.items) {
        if (it.type !== 'pipe' || exclude.has(it.id) || isHidden(it)) continue;
        const pts = it.points;
        for (let i = 1; i < pts.length; i++) {
          const q = G.distToSegment(p, pts[i - 1], pts[i]);
          if (q.d <= r && (!best || q.d < best.d)) best = { d: q.d, id: it.id, seg: i - 1, x: q.x, y: q.y, a: pts[i - 1], b: pts[i] };
        }
      }
      if (best) {
        let x = best.x, y = best.y;
        // slide along the segment to the grid where the segment is axis-aligned
        if (gridOn && Math.abs(best.a[1] - best.b[1]) < EPS) x = PID.clamp(G.snap(x, gridSize()), Math.min(best.a[0], best.b[0]), Math.max(best.a[0], best.b[0]));
        else if (gridOn && Math.abs(best.a[0] - best.b[0]) < EPS) y = PID.clamp(G.snap(y, gridSize()), Math.min(best.a[1], best.b[1]), Math.max(best.a[1], best.b[1]));
        return { x, y, pipe: { id: best.id, seg: best.seg, x, y } };
      }
    }
    if (gridOn) return G.snapPt(p, gridSize());
    return p;
  }
  function gridPt(pt, alt) {
    return snapOn(alt) ? G.snapPt(pt, gridSize()) : { x: pt.x, y: pt.y };
  }

  /** Context object handed to tools (§6). `snapped` is computed lazily (ports + pipes + grid). */
  function makeCtx(ev, opts = {}) {
    const cx = ev && isFinite(ev.clientX) ? ev.clientX : (st.lastClient ? st.lastClient.x : 0);
    const cy = ev && isFinite(ev.clientY) ? ev.clientY : (st.lastClient ? st.lastClient.y : 0);
    const world = opts.world || screenToWorld(cx, cy);
    let el = ev && ev.target;
    // while the pointer is captured, events target the svg: look up what is really under the pointer
    if (opts.hit || !el || el === st.svg || (ev && ev.pointerId !== undefined && st.svg.hasPointerCapture && safe(() => st.svg.hasPointerCapture(ev.pointerId), false))) {
      el = document.elementFromPoint(cx, cy);
    }
    const ctx = {
      world, target: classify(el),
      shift: !!(ev && ev.shiftKey), alt: !!(ev && ev.altKey), ctrl: !!(ev && (ev.ctrlKey || ev.metaKey)),
      button: ev && ev.button !== undefined ? ev.button : 0,
      clientX: cx, clientY: cy, event: ev || null, pointerType: (ev && ev.pointerType) || 'mouse',
      editor: Editor, zoom: st.view.zoom,
      snap: o => snap(world, Object.assign({ alt: ctx.alt }, o || {})),
    };
    let snapped = null;
    Object.defineProperty(ctx, 'snapped', {
      enumerable: true, configurable: true,
      get() { if (!snapped) snapped = snap(world, { ports: true, pipes: true, alt: ctx.alt }); return snapped; },
      set(v) { snapped = v; },
    });
    return ctx;
  }

  /* ================================================================================================================
   * Tools, cursor, status
   * ============================================================================================================== */

  function registerTool(name, tool) {
    if (!name || !tool || typeof tool !== 'object') return null;
    if (!tool.name) tool.name = name;
    st.tools.set(name, tool);
    return tool;
  }
  function getTool(name) { return st.tools.get(name || st.toolName) || null; }

  /** Switch tool. Returns false when the tool is not registered. */
  function setTool(name, opts = {}) {
    const tool = st.tools.get(name);
    if (!tool) {
      if (name === 'pipe') toast('The pipe tool is not available.', 'warn');
      return false;
    }
    if (st.gesture) cancelGesture();
    if (st.editor) closeEditor(true);
    const prev = st.tool;
    if (prev && typeof prev.deactivate === 'function') safe(() => prev.deactivate(name));
    st.toolName = name;
    st.tool = tool;
    st.toolOpts = opts || {};
    st.hoverId = null;
    clearLayer(ov('ghost'));
    if (st.svg) {
      st.svg.className.baseVal = st.svg.className.baseVal.replace(/\btool-[\w-]+/g, '').trim() + ` tool-${name}`;
    }
    st.baseCursor = tool.cursor || 'default';
    if (typeof tool.activate === 'function') safe(() => tool.activate(st.toolOpts));
    applyCursor();
    setStatus(typeof tool.hint === 'function' ? tool.hint() : (tool.hint || ''));
    redrawOverlay();
    bus.emit('tool:change', { name, opts: st.toolOpts });
    return true;
  }
  function callTool(method, ev, ctx) {
    const t = st.tool;
    if (t && typeof t[method] === 'function') return safe(() => t[method](ev, ctx), false);
    return false;
  }

  function applyCursor() {
    if (!st.svg) return;
    let c;
    if (st.gesture) c = st.gesture.cursor || st.baseCursor;
    else if (st.spaceDown) c = 'grab';
    else c = st.baseCursor || (st.tool && st.tool.cursor) || 'default';
    st.svg.style.cursor = c || 'default';
  }
  /** Set the canvas cursor (CSS value); empty = the current tool's cursor. */
  function setCursor(css) {
    st.baseCursor = css || (st.tool && st.tool.cursor) || 'default';
    applyCursor();
  }
  function setStatus(text) { bus.emit('status', text ? String(text) : ''); }
  function toolHint() {
    const t = st.tool;
    return t ? (typeof t.hint === 'function' ? t.hint() : (t.hint || '')) : '';
  }

  function emitCursor(world) {
    st.cursorWorld = world;
    if (st.cursorRaf) return;
    st.cursorRaf = requestAnimationFrame(() => {
      st.cursorRaf = 0;
      const w = st.cursorWorld;
      bus.emit('cursor:move', w ? { x: Math.round(w.x * 10) / 10, y: Math.round(w.y * 10) / 10 } : null);
    });
  }

  function focusCanvas() {
    if (!st.svg) return;
    const ae = document.activeElement;
    if (ae === st.svg) return;
    try { st.svg.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  /* ================================================================================================================
   * Gestures (a press that is being dragged: pan, move, marquee, scale, ...)
   * gesture = {cursor, move(ev, ctx), up(ev, ctx), cancel(), redraw?()}
   * ============================================================================================================== */

  function beginGesture(g) {
    if (!g) return null;
    if (st.gesture) cancelGesture();
    st.gesture = g;
    if (st.svg) st.svg.classList.add('gesturing');
    document.body.classList.add('pid-dragging'); // no text selection anywhere while dragging
    st.hoverId = null;
    applyCursor();
    redrawOverlay();
    return g;
  }
  function endGesture() {
    st.gesture = null;
    if (st.svg) st.svg.classList.remove('gesturing', 'hand-pan');
    if (!(st.toolName === 'pan' && st.toolOpts && st.toolOpts.fromHold)) hideHandBadge();
    document.body.classList.remove('pid-dragging');
    clearLayer(ov('guides'));
    clearLayer(ov('marquee'));
    applyCursor();
    redrawOverlay();
    setStatus(toolHint());
  }
  /** Cancel the active drag and restore what it changed. */
  function cancelGesture() {
    const g = st.gesture;
    if (!g) return false;
    st.gesture = null;
    safe(() => { if (g.cancel) g.cancel(); });
    endGesture();
    return true;
  }

  /** A press that turns into a drag after a few pixels: onDrag(ctx0, ctx) returns the real gesture. */
  function pressGesture(ev0, ctx0, { onDrag, onClick, cursor }) {
    const sx = ev0.clientX, sy = ev0.clientY;
    const thr = ev0.pointerType === 'touch' ? DRAG_PX_TOUCH : DRAG_PX;
    let real = null;
    const g = {
      cursor,
      move(ev, ctx) {
        if (!real) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < thr) return;
          real = (onDrag && onDrag(ctx0, ctx)) || { move() {}, up() {}, cancel() {} };
          if (real.cursor) { g.cursor = real.cursor; applyCursor(); }
          g.redraw = real.redraw;
        }
        real.move(ev, ctx);
      },
      up(ev, ctx) { if (real) real.up(ev, ctx); else if (onClick) onClick(ev, ctx); },
      cancel() { if (real && real.cancel) real.cancel(); },
    };
    return g;
  }

  function panGesture(ev0) {
    let lx = ev0.clientX, ly = ev0.clientY;
    return {
      cursor: 'grabbing',
      move(ev) { panBy(ev.clientX - lx, ev.clientY - ly); lx = ev.clientX; ly = ev.clientY; },
      up() {},
      cancel() {},
    };
  }

  /* ---------------------------------------------- transform plans ------------------------------------------- */

  function geomOf(it) {
    if (it.type === 'pipe') {
      return { points: it.points.map(p => [p[0], p[1]]), from: it.from ? Object.assign({}, it.from) : null, to: it.to ? Object.assign({}, it.to) : null };
    }
    if (it.type === 'shape') return { x: it.x, y: it.y, w: it.w, h: it.h };
    if (it.type === 'component') return { x: it.x, y: it.y, rot: it.rot, flipX: it.flipX, flipY: it.flipY, scale: it.scale, labelDx: it.labelDx, labelDy: it.labelDy };
    if (it.type === 'text') return { x: it.x, y: it.y, rot: it.rot };
    return { x: it.x, y: it.y, w: it.w };
  }
  function translatedPatch(it, g, dx, dy) {
    if (it.type === 'pipe') return { points: g.points.map(p => [clean(p[0] + dx), clean(p[1] + dy)]) };
    return { x: clean(g.x + dx), y: clean(g.y + dy) };
  }

  /** items plus the valves, gauges … standing on the headers of the equipment among them (they stay with it). */
  function withFittings(items, own) {
    const HL = PID.HeaderLayout, have = new Set(items.map(i => i.id)), out = items.slice();
    if (!HL) return out;
    for (const it of items) if (it.type === 'component' && it.nozzles) for (const id of safe(() => HL.fittings(st.doc, it.id, own), [])) {
      const f = !have.has(id) && st.doc.get(id);
      if (f && !PID.isLocked(f, st.doc)) { have.add(id); out.push(f); }
    }
    return out;
  }

  /** What moves when `items` are transformed together:
   *  others  — non-pipe items, transformed directly
   *  rigid   — pipes transformed with them: selected pipes that are not tied to a static component, plus unselected
   *            pipes whose both ends are connected to transformed components
   *  comps   — ids of transformed components (their other pipes follow via PID.Pipes.followComponents)
   *  affected — id -> geometry snapshot of everything that may change (for cancel / restore)
   *  branches — the same for the lines that tee into one of these and follow it (pipes.js) */
  function planTransform(items) {
    const d = st.doc;
    items = withFittings(items);
    const ids = new Set(items.map(i => i.id));
    const comps = new Set(items.filter(i => i.type === 'component').map(i => i.id));
    const others = items.filter(i => i.type !== 'pipe');
    const rigid = [];
    for (const p of items) {
      if (p.type !== 'pipe') continue;
      const ends = [p.from, p.to].filter(Boolean);
      const toMoving = ends.some(e => comps.has(e.item));
      const toStatic = ends.some(e => !comps.has(e.item));
      if (toMoving && toStatic) continue; // re-routed by followComponents instead
      rigid.push(p);
    }
    for (const p of d.pipes()) {
      if (ids.has(p.id) || p.locked) continue;
      if (p.from && p.to && comps.has(p.from.item) && comps.has(p.to.item)) rigid.push(p);
    }
    const rigidIds = new Set(rigid.map(p => p.id));
    const affected = new Map();
    for (const it of others.concat(rigid)) affected.set(it.id, geomOf(it));
    for (const id of comps) for (const p of d.connectedPipes(id)) if (!affected.has(p.id)) affected.set(p.id, geomOf(p));
    const branches = new Map(), teed = pipesFn('withBranches');
    if (teed) for (const id of teed(d, Array.from(affected.keys()))) if (!affected.has(id)) branches.set(id, geomOf(d.get(id)));
    return { items, others, rigid, rigidIds, comps: Array.from(comps), affected, branches };
  }
  /** Put every item of a plan back to its snapshot. */
  function restorePlan(plan) {
    const patches = [];
    for (const [id, g] of [...plan.affected, ...plan.branches]) if (st.doc.has(id)) patches.push({ id, patch: PID.clone(g) });
    if (patches.length) st.doc.updateMany(patches);
  }
  /** Rigid pipes that moved away from components that stayed: disconnect those ends. */
  function detachStaticEnds(plan) {
    const comps = new Set(plan.comps);
    const patches = [];
    for (const p of plan.rigid) {
      const cur = st.doc.get(p.id);
      if (!cur) continue;
      const patch = {};
      if (cur.from && !comps.has(cur.from.item)) patch.from = null;
      if (cur.to && !comps.has(cur.to.item)) patch.to = null;
      if (Object.keys(patch).length) patches.push({ id: p.id, patch });
    }
    if (patches.length) st.doc.updateMany(patches);
  }
  /** Connected pipes follow moved / rotated components (pipes.js, else a simple local fallback). */
  function follow(compIds, excludeIds) {
    if (!compIds || !compIds.length) return;
    const exclude = excludeIds ? Array.from(excludeIds) : [];
    const fn = pipesFn('followComponents');
    if (fn) safe(() => fn(compIds, { exclude }));
    else safe(() => fallbackFollow(compIds, exclude));
  }

  /* ---------------------------------------------- move ------------------------------------------------------ */

  function anchorOf(it, g) {
    if (it.type === 'pipe') return { x: g.points[0][0], y: g.points[0][1] };
    return { x: g.x, y: g.y };
  }

  /** Ports of other components and free pipe ends a moving component can snap to. */
  function magnetTargets(comp, plan) {
    const d = st.doc;
    const out = [];
    const skip = new Set(plan ? plan.affected.keys() : []);
    skip.add(comp.id);
    for (const it of d.items) {
      if (skip.has(it.id) || isHidden(it)) continue;
      if (it.type === 'component') {
        for (const q of PID.Symbols.portsWorld(it, defOf(it))) out.push({ x: q.x, y: q.y, item: it.id, port: q.id });
      } else if (it.type === 'pipe' && !PID.isLocked(it, st.doc)) {
        const n = it.points.length;
        if (!it.from) out.push({ x: it.points[0][0], y: it.points[0][1], pipe: it.id, end: 'from' });
        if (!it.to) out.push({ x: it.points[n - 1][0], y: it.points[n - 1][1], pipe: it.id, end: 'to' });
      }
    }
    return out;
  }
  /** Best port-to-target match for a component at (x, y) within MAGNET_PX: {dx, dy, port, target}. */
  function findMagnet(comp, x, y, targets) {
    if (!targets || !targets.length) return null;
    const cand = Object.assign({}, comp, { x, y });
    const r = px(MAGNET_PX);
    let best = null;
    for (const p of PID.Symbols.portsWorld(cand, defOf(comp))) {
      for (const t of targets) {
        const dd = Math.hypot(t.x - p.x, t.y - p.y);
        if (dd <= r && (!best || dd < best.d)) best = { d: dd, dx: t.x - p.x, dy: t.y - p.y, port: p.id, target: t };
      }
    }
    return best;
  }
  /** Smart alignment of a component centre with other component centres: {dx, dy, guides}. */
  function alignTo(c, targets) {
    const r = px(ALIGN_PX);
    let bx = null, by = null;
    for (const t of targets) {
      const ddx = Math.abs(t.x - c.x), ddy = Math.abs(t.y - c.y);
      if (ddx <= r && (!bx || ddx < bx.d)) bx = { d: ddx, t };
      if (ddy <= r && (!by || ddy < by.d)) by = { d: ddy, t };
    }
    const out = { dx: bx ? bx.t.x - c.x : 0, dy: by ? by.t.y - c.y : 0, guides: [] };
    const x = c.x + out.dx, y = c.y + out.dy;
    if (bx) out.guides.push({ x1: x, y1: Math.min(y, bx.t.y) - px(24), x2: x, y2: Math.max(y, bx.t.y) + px(24) });
    if (by) out.guides.push({ x1: Math.min(x, by.t.x) - px(24), y1: y, x2: Math.max(x, by.t.x) + px(24), y2: y });
    return out;
  }
  function drawGuides(guides, magnet) {
    const g = ov('guides');
    clearLayer(g);
    for (const l of guides || []) g.appendChild(S('line', Object.assign({ class: 'guide', 'stroke-width': px(1), 'stroke-dasharray': `${f(px(3))} ${f(px(3))}` }, l)));
    if (magnet && magnet.target) {
      g.appendChild(S('circle', { class: 'magnet', cx: magnet.target.x, cy: magnet.target.y, r: px(6), 'stroke-width': px(1.5) }));
    }
  }

  function moveGesture(ctx0, anchorId) {
    const items = movableSelection();
    if (!items.length) { toast('Locked items cannot be moved.', 'warn'); return null; }
    const plan = planTransform(items);
    const anchorItem = items.find(i => i.id === anchorId) || items[0];
    const a0 = anchorOf(anchorItem, plan.affected.get(anchorItem.id));
    const single = items.length === 1 && items[0].type === 'component' ? items[0] : null;
    const targets = single ? magnetTargets(single, plan) : null;
    const alignTargets = anchorItem.type === 'component' && items.length <= 12
      ? st.doc.components().filter(c => !plan.affected.has(c.id) && !isHidden(c)).map(c => ({ x: c.x, y: c.y })) : null;
    const label = labelFor(items);
    let cur = { dx: 0, dy: 0 }, magnet = null, guides = [];

    function apply(dx, dy) {
      cur = { dx, dy };
      const patches = [];
      for (const it of plan.others) patches.push({ id: it.id, patch: translatedPatch(it, plan.affected.get(it.id), dx, dy) });
      for (const p of plan.rigid) patches.push({ id: p.id, patch: translatedPatch(p, plan.affected.get(p.id), dx, dy) });
      st.doc.updateMany(patches);
      follow(plan.comps, plan.rigidIds);
      redrawOverlay();
    }
    return {
      cursor: 'move',
      move(ev, ctx) {
        const rdx = ctx.world.x - ctx0.world.x, rdy = ctx.world.y - ctx0.world.y;
        let dx = rdx, dy = rdy;
        const gs = gridSize();
        if (snapOn(ctx.alt)) { dx = G.snap(a0.x + rdx, gs) - a0.x; dy = G.snap(a0.y + rdy, gs) - a0.y; }
        magnet = null; guides = [];
        if (single && !ctx.alt) {
          const m = findMagnet(single, a0.x + rdx, a0.y + rdy, targets);
          if (m) { magnet = m; dx = rdx + m.dx; dy = rdy + m.dy; }
        }
        if (!magnet && alignTargets && alignTargets.length && !ctx.alt) {
          const al = alignTo({ x: a0.x + dx, y: a0.y + dy }, alignTargets);
          dx += al.dx; dy += al.dy; guides = al.guides;
        }
        dx = clean(dx); dy = clean(dy);
        if (dx !== cur.dx || dy !== cur.dy) apply(dx, dy);
        drawGuides(guides, magnet);
        setStatus(`Move ${label}: Δ ${f(dx, 1)}, ${f(dy, 1)}${magnet ? ' · snapped to port' : ''} · Alt = no snap · Esc = cancel`);
      },
      redraw() { drawGuides(guides, magnet); },
      up() {
        if (!cur.dx && !cur.dy) { restorePlan(plan); return; }
        detachStaticEnds(plan);
        if (magnet && magnet.target && magnet.target.pipe && single) {
          const t = magnet.target;
          const p = st.doc.get(t.pipe);
          if (p && !p[t.end]) {
            const port = PID.Symbols.port(st.doc.get(single.id), magnet.port, defOf(single));
            const pts = p.points.map(q => q.slice());
            if (port) pts[t.end === 'from' ? 0 : pts.length - 1] = [port.x, port.y];
            st.doc.update(p.id, { [t.end]: { item: single.id, port: magnet.port }, points: pts });
          }
        }
        st.doc.commit(`Move ${label}`);
      },
      cancel() { restorePlan(plan); },
    };
  }

  /* ---------------------------------------------- marquee --------------------------------------------------- */

  function segHitsBox(a, b, R) {
    if (G.boxContains(R, a) || G.boxContains(R, b)) return true;
    const c = [[R.x, R.y], [R.x + R.w, R.y], [R.x + R.w, R.y + R.h], [R.x, R.y + R.h]];
    for (let i = 0; i < 4; i++) if (G.segmentIntersection(a, b, c[i], c[(i + 1) % 4])) return true;
    return false;
  }
  /** Items hit by a world rectangle: 'window' = fully enclosed, 'crossing' = touched. */
  function itemsInBox(R, mode) {
    const out = [];
    for (const it of st.doc.items) {
      if (isHidden(it)) continue;
      let pts = null;
      if (it.type === 'pipe') pts = it.points;
      else if (it.type === 'shape' && it.shape === 'line') pts = [[it.x, it.y], [it.x + it.w, it.y + it.h]];
      if (pts) {
        if (mode === 'window' ? pts.every(p => G.boxContains(R, p)) : pts.some((p, i) => i > 0 && segHitsBox(pts[i - 1], p, R)) || (pts.length === 1 && G.boxContains(R, pts[0]))) out.push(it.id);
        continue;
      }
      const b = itemBox(it);
      if (!b) continue;
      const inside = b.x >= R.x && b.y >= R.y && b.x + b.w <= R.x + R.w && b.y + b.h <= R.y + R.h;
      if (mode === 'window' ? inside : G.boxesIntersect(b, R)) out.push(it.id);
    }
    return out;
  }

  function marqueeGesture(ctx0, additive) {
    const base = additive ? st.selection.slice() : [];
    const p0 = ctx0.world;
    let R = null, mode = 'window', hits = [];
    function draw() {
      const g = ov('marquee');
      clearLayer(g);
      if (!R) return;
      for (const id of hits) {
        const it = st.doc.get(id);
        const o = it && outlineFor(it, 'hover');
        if (o) g.appendChild(o);
      }
      g.appendChild(S('rect', {
        class: `marquee marquee-${mode}`, x: R.x, y: R.y, width: R.w, height: R.h, 'stroke-width': px(1),
        'stroke-dasharray': mode === 'crossing' ? `${f(px(5))} ${f(px(3))}` : null,
      }));
    }
    return {
      cursor: 'crosshair',
      move(ev, ctx) {
        const p = ctx.world;
        R = { x: Math.min(p0.x, p.x), y: Math.min(p0.y, p.y), w: Math.abs(p.x - p0.x), h: Math.abs(p.y - p0.y) };
        mode = p.x >= p0.x ? 'window' : 'crossing';
        hits = itemsInBox(R, mode);
        draw();
        setStatus(`${mode === 'window' ? 'Window selection (items fully inside)' : 'Crossing selection (items touched)'} · ${plural(hits.length, 'item')}`);
      },
      redraw: draw,
      up() { if (R) select(uniq(base.concat(hits))); },
      cancel() {},
    };
  }

  /* ---------------------------------------------- scale / resize handles ------------------------------------ */

  function scaleGesture(it) {
    const plan = planTransform([it]);
    const c = { x: it.x, y: it.y };
    const s0 = +it.scale || 1;
    let r0 = null, cur = s0;
    return {
      cursor: 'nwse-resize',
      move(ev, ctx) {
        const r = G.dist(ctx.world, c);
        if (r0 === null) r0 = Math.max(px(4), r);
        let s = s0 * r / r0;
        if (!ctx.shift) s = PID.round(s, SCALE_STEP);
        s = clean(PID.clamp(s, SCALE_MIN, SCALE_MAX));
        if (s !== cur) {
          cur = s;
          st.doc.update(it.id, { scale: s });
          follow([it.id]);
          redrawOverlay();
        }
        setStatus(`Scale ${Math.round(cur * 100)} %${ctx.shift ? '' : ' · steps of 25 % (Shift = free)'}`);
      },
      up() { if (cur !== s0) st.doc.commit(`Scale ${itemLabel(it)}`); else restorePlan(plan); },
      cancel() { restorePlan(plan); },
      init(ctx0) { r0 = Math.max(px(4), G.dist(ctx0.world, c)); },
    };
  }

  function constrain45(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const L = Math.hypot(dx, dy);
    const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    return { x: clean(from.x + Math.cos(a) * L), y: clean(from.y + Math.sin(a) * L) };
  }

  function resizeGesture(it, handle) {
    const g0 = geomOf(it);
    const kind = handle.split(':')[1];
    const label = itemLabel(it);
    let changed = false;
    const box0 = itemBox(it);
    return {
      cursor: kind === 'nw' || kind === 'se' ? 'nwse-resize' : kind === 'ne' || kind === 'sw' ? 'nesw-resize' : 'move',
      move(ev, ctx) {
        let P = gridPt(ctx.world, ctx.alt);
        let patch;
        if (it.type === 'shape' && it.shape === 'line') {
          const a = { x: g0.x, y: g0.y }, b = { x: g0.x + g0.w, y: g0.y + g0.h };
          if (kind === '0') { if (ctx.shift) P = constrain45(b, P); patch = { x: P.x, y: P.y, w: clean(b.x - P.x), h: clean(b.y - P.y) }; }
          else { if (ctx.shift) P = constrain45(a, P); patch = { w: clean(P.x - a.x), h: clean(P.y - a.y) }; }
        } else if (it.type === 'shape') {
          const x0 = Math.min(g0.x, g0.x + g0.w), y0 = Math.min(g0.y, g0.y + g0.h);
          const x1 = Math.max(g0.x, g0.x + g0.w), y1 = Math.max(g0.y, g0.y + g0.h);
          const F = { x: kind.indexOf('w') >= 0 ? x1 : x0, y: kind.indexOf('n') >= 0 ? y1 : y0 };
          if (ctx.shift) {
            const side = Math.max(Math.abs(P.x - F.x), Math.abs(P.y - F.y));
            P = { x: F.x + Math.sign(P.x - F.x || 1) * side, y: F.y + Math.sign(P.y - F.y || 1) * side };
          }
          patch = { x: Math.min(F.x, P.x), y: Math.min(F.y, P.y), w: Math.max(1, Math.abs(P.x - F.x)), h: Math.max(1, Math.abs(P.y - F.y)) };
        } else if (it.type === 'block') {
          const w0 = +g0.w || (box0 ? box0.w : 260);
          const right = g0.x + w0;
          if (kind === 'nw' || kind === 'sw') { const x = Math.min(P.x, right - 80); patch = { x, w: clean(right - x) }; }
          else patch = { w: clean(Math.max(80, P.x - g0.x)) };
        }
        if (patch) { st.doc.update(it.id, patch); changed = true; redrawOverlay(); }
        const cur = st.doc.get(it.id);
        if (cur && cur.type === 'shape') setStatus(`${f(Math.abs(cur.w), 1)} × ${f(Math.abs(cur.h), 1)}${ctx.shift ? '' : ' · Shift = ' + (it.shape === 'line' ? '45°' : 'square')}`);
      },
      up() { if (changed) st.doc.commit(`Resize ${label}`); },
      cancel() { st.doc.update(it.id, g0); },
    };
  }

  /** Fallback vertex drag for pipes (only used when pipes.js does not provide beginHandleDrag). */
  function vertexGesture(pipe, index) {
    const g0 = geomOf(pipe);
    return {
      cursor: 'move',
      move(ev, ctx) {
        const P = gridPt(ctx.world, ctx.alt);
        const pts = g0.points.map(p => p.slice());
        pts[index] = [P.x, P.y];
        const patch = { points: pts };
        if (index === 0 && g0.from) patch.from = null;
        if (index === pts.length - 1 && g0.to) patch.to = null;
        st.doc.update(pipe.id, patch);
        redrawOverlay();
      },
      up() { st.doc.commit('Edit line'); },
      cancel() { st.doc.update(pipe.id, PID.clone(g0)); },
    };
  }

  function handleGesture(it, handle, ctx0) {
    if (!it || PID.isLocked(it, st.doc)) return null;
    if (/^scale:/.test(handle)) {
      if (it.type === 'component') { const g = scaleGesture(it); g.init(ctx0); return g; }
      return resizeGesture(it, handle);
    }
    if (/^lend:/.test(handle)) return resizeGesture(it, handle);
    if (it.type === 'pipe') {
      const begin = pipesFn('beginHandleDrag');
      if (begin) {
        const drag = safe(() => begin(it.id, handle, ctx0), null);
        if (!drag) return null;
        return {
          cursor: drag.cursor || 'move',
          move(ev, ctx) { if (drag.move) drag.move(ctx); redrawOverlay(); },
          up(ev, ctx) { if (drag.end) drag.end(ctx); if (st.doc.dirty) st.doc.commit('Edit line'); },
          cancel() { if (drag.cancel) drag.cancel(); },
        };
      }
      const m = /^v:(\d+)$/.exec(handle);
      if (m) return vertexGesture(it, +m[1]);
    }
    return null;
  }

  /* ---------------------------------------------- label drag ------------------------------------------------ */

  /** Fraction (0..1) of the polyline length at the point closest to pt. */
  function fractionAlong(pts, pt) {
    let total = 0, acc = 0, best = null;
    for (let i = 1; i < pts.length; i++) {
      const L = G.dist(pts[i - 1], pts[i]);
      const q = G.distToSegment(pt, pts[i - 1], pts[i]);
      if (!best || q.d < best.d) best = { d: q.d, at: total + q.t * L };
      total += L;
    }
    acc = best ? best.at : 0;
    return total > EPS ? PID.clamp(acc / total, 0, 1) : 0.5;
  }

  function labelGesture(it, ctx0) {
    const g0 = it.type === 'pipe' ? { labelPos: it.labelPos } : { labelDx: +it.labelDx || 0, labelDy: +it.labelDy || 0 };
    let changed = false;
    return {
      cursor: 'move',
      move(ev, ctx) {
        let patch;
        if (it.type === 'pipe') {
          const cur = st.doc.get(it.id);
          patch = { labelPos: Math.round(fractionAlong(cur.points, ctx.world) * 1000) / 1000 };
        } else {
          const dx = ctx.world.x - ctx0.world.x, dy = ctx.world.y - ctx0.world.y;
          patch = { labelDx: Math.round(g0.labelDx + dx), labelDy: Math.round(g0.labelDy + dy) };
        }
        st.doc.update(it.id, patch);
        changed = true;
        redrawOverlay();
      },
      up() { if (changed) st.doc.commit('Move label'); },
      cancel() { st.doc.update(it.id, g0); },
    };
  }

  /* ================================================================================================================
   * Select & pan tools
   * ============================================================================================================== */

  function pressItem(ev, ctx) {
    const id = ctx.target.id;
    const it = ctx.target.item;
    const additive = ctx.shift || ctx.ctrl;
    const was = isSelected(id);
    if (additive) { if (!was) select([id], { add: true }); } else if (!was) select([id]);
    beginGesture(pressGesture(ev, ctx, {
      onDrag: c0 => {
        if (!isSelected(id)) return null;
        if (PID.isLocked(it, st.doc)) return marqueeGesture(c0, additive);
        return moveGesture(c0, id);
      },
      onClick: () => {
        if (additive && was) select([id], { toggle: true });
        else if (!additive && was && st.selection.length > 1) select([id]);
      },
    }));
  }
  function pressCanvas(ev, ctx) {
    const additive = ctx.shift || ctx.ctrl;
    const touch = ctx.pointerType === 'touch';
    beginGesture(pressGesture(ev, ctx, {
      onDrag: c0 => (touch ? panGesture(ev) : marqueeGesture(c0, additive)),
      onClick: () => { if (!additive) clearSelection(); },
    }));
  }
  function pressHandle(ev, ctx) {
    const t = ctx.target;
    if (!t.item) return;
    const id = t.item.id;
    beginGesture(pressGesture(ev, ctx, { onDrag: c0 => handleGesture(st.doc.get(id), t.handle, c0) }));
  }
  function currentLineType() {
    const P = PID.Pipes;
    let t = st.lineType;
    if (P && typeof P.lineType === 'string') t = P.lineType;
    else if (P && typeof P.getLineType === 'function') t = safe(() => P.getLineType(), t);
    if (!t && st.doc) t = st.doc.settings.defaultLineType;
    return t && PID.LineTypes[t] ? t : 'process';
  }
  /** Line type for a line started from a port: a signal port (instrument bubble, actuator, driver shaft) gets a
   *  signal line even while a process line type is current — the last signal type used, else Electric
   *  (Mechanical Link for shaft ports). */
  function lineTypeForPort(item, portId) {
    const cur = currentLineType();
    const def = defOf(item);
    const p = def && Array.isArray(def.ports) ? def.ports.find(x => x.id === portId) : null;
    if (!p || p.kind !== 'signal' || PID.LineTypes.get(cur).group === 'signal') return cur;
    if (/^shaft/i.test(portId) && PID.LineTypes.mechanical) return 'mechanical';
    return st.lastSignalType && PID.LineTypes[st.lastSignalType] ? st.lastSignalType : 'electric';
  }
  /** Press on a port marker: start a pipe from it (pipes.js handles the press-drag-release). */
  function pressPort(ev, ctx) {
    const t = ctx.target;
    if (st.tools.has('pipe') && t.item && !PID.isLocked(t.item, st.doc)) {
      const port = PID.Symbols.port(t.item, t.port, defOf(t.item));
      const before = currentLineType();
      const lineType = lineTypeForPort(t.item, t.port);
      setTool('pipe', {
        startPort: { item: t.id, port: t.port, x: port ? port.x : ctx.world.x, y: port ? port.y : ctx.world.y, dir: port ? port.dir : 'any' },
        lineType, pointerEvent: ev, ctx, returnTo: 'select',
      });
      if (lineType !== before) {
        // the signal type was picked for this one line only: put the user's line type back once the gesture ends
        const off = bus.on('tool:change', e => {
          if (e && e.name === 'pipe') return;
          off();
          const P = PID.Pipes;
          if (P && typeof P.setLineType === 'function' && currentLineType() === lineType) safe(() => P.setLineType(before));
        });
      }
      return;
    }
    pressItem(ev, { world: ctx.world, target: { kind: 'item', id: t.id, item: t.item }, shift: ctx.shift, ctrl: ctx.ctrl, alt: ctx.alt, pointerType: ctx.pointerType });
  }

  function handleHint(h) {
    if (/^scale:/.test(h)) {
      const it = selectedItems()[0];
      return it && it.type === 'component' ? 'Drag to scale (steps of 25 %, Shift = free)' : 'Drag to resize (Shift = square)';
    }
    if (/^lend:/.test(h)) return 'Drag to move the end point (Shift = 45°)';
    return 'Drag to edit the line';
  }
  function hoverSelect(ctx) {
    const t = ctx.target;
    let id = null;
    if (t.kind === 'item' || t.kind === 'label') id = t.id;
    else if (t.kind === 'port' || t.kind === 'handle') id = st.hoverId || t.id || null;
    setHover(id);
    let hint = '';
    if (t.kind === 'port') hint = st.tools.has('pipe') ? 'Drag from the port to draw a pipe — release on another port to connect' : 'Port';
    else if (t.kind === 'handle') hint = handleHint(t.handle);
    else if (t.kind === 'label' && isSelected(t.id) && st.selection.length === 1) hint = 'Drag to move the label';
    else if ((t.kind === 'item' || t.kind === 'label') && t.item && PID.isLocked(t.item, st.doc)) hint = `${itemLabel(t.item)} is locked ${t.item.locked ? '(Ctrl+Shift+L to unlock)' : 'with its layer (View ▸ Layers…)'}`;
    else if (t.kind === 'item' && t.item) hint = `${describeItem(t.item)} · double-click to edit`;
    setHint(hint || toolHint());
  }
  function describeItem(it) {
    if (it.type === 'component') { const d = defOf(it); return it.tag ? `${it.tag} — ${d.name}` : d.name; }
    if (it.type === 'pipe') return `${PID.LineTypes.get(it.lineType).name}${it.lineNo ? ' ' + it.lineNo : ''}`;
    return itemLabel(it).replace(/^./, c => c.toUpperCase());
  }
  function setHint(text) {
    if (text === st.lastHint) return;
    st.lastHint = text;
    setStatus(text);
  }

  const SelectTool = {
    cursor: 'default',
    hint: 'Click to select · drag to move · Shift+click adds · drag on empty space to box-select (→ enclosed, ← touching) · right-click for more',
    activate() { st.lastHint = null; },
    deactivate() { setHover(null); },
    pointerDown(ev, ctx) {
      const t = ctx.target;
      if (t.kind === 'handle') return pressHandle(ev, ctx);
      if (t.kind === 'port') return pressPort(ev, ctx);
      if (t.kind === 'label' && t.item && !PID.isLocked(t.item, st.doc) && st.selection.length === 1 && st.selection[0] === t.id &&
          (t.item.type === 'component' || t.item.type === 'pipe')) {
        const it = t.item;
        beginGesture(pressGesture(ev, ctx, { onDrag: c0 => labelGesture(it, c0) }));
        return;
      }
      if (t.kind === 'item' || t.kind === 'label') return pressItem(ev, ctx);
      return pressCanvas(ev, ctx);
    },
    pointerMove(ev, ctx) { hoverSelect(ctx); },
    pointerLeave() { setHover(null); },
    dblClick(ev, ctx) { editTarget(ctx.target, ctx); return true; },
  };

  const PanTool = {
    cursor: 'grab',
    hint: () => (st.toolOpts && st.toolOpts.fromHold
      ? 'Hand: drag to move the drawing · click without dragging or press Esc to go back to Select'
      : 'Drag to pan · Ctrl+wheel or pinch to zoom · Esc returns to Select'),
    activate(opts) { if (opts && opts.fromHold) showHandBadge(st.lastClient); },
    deactivate() { hideHandBadge(); },
    pointerDown(ev) {
      const g = panGesture(ev);
      const sx = ev.clientX, sy = ev.clientY, thr = ev.pointerType === 'touch' ? DRAG_PX_TOUCH : DRAG_PX;
      // Hand entered by press-and-hold: a click without dragging returns to Select
      if (st.toolOpts && st.toolOpts.fromHold) {
        g.hand = true;
        g.up = e => { if (Math.hypot(e.clientX - sx, e.clientY - sy) < thr) setTool('select'); };
      }
      beginGesture(g);
    },
    pointerMove(ev) { if (st.toolOpts && st.toolOpts.fromHold) showHandBadge({ x: ev.clientX, y: ev.clientY }); },
    pointerLeave() { if (st.toolOpts && st.toolOpts.fromHold) hideHandBadge(); },
    keyDown(ev) {
      if (ev.key === 'Escape') { setTool('select'); return true; }
      return false;
    },
  };

  /* ================================================================================================================
   * Pointer, wheel and touch handling
   * ============================================================================================================== */

  function onPointerDown(ev) {
    if (!st.doc) return;
    st.lastClient = { x: ev.clientX, y: ev.clientY };
    st.pointerInside = true;
    if (st.editor) {
      // the press only closes the inline editor
      ev.preventDefault();
      closeEditor(true);
      focusCanvas();
      return;
    }
    flushNudge();
    if (ev.button > 1) return; // right button: 'contextmenu'; back / forward buttons: ignored
    st.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, type: ev.pointerType });
    if (ev.pointerType === 'touch' && st.pointers.size >= 2) { clearHold(); ev.preventDefault(); startPinch(); return; }
    if (st.gesture) return; // another button while dragging
    ev.preventDefault(); // no text selection, native drag or middle-click autoscroll
    focusCanvas();
    const ctx = makeCtx(ev);
    try { st.svg.setPointerCapture(ev.pointerId); } catch (e) { /* not capturable */ }
    if (ev.button === 1 || (ev.button === 0 && st.spaceDown)) { beginGesture(panGesture(ev)); return; }
    callTool('pointerDown', ev, ctx);
    armHold(ev);
  }

  /* Press and hold (mouse or touch) on the sheet with the Select tool: after HOLD_MS without moving, the press turns
   * into a hand (pan) drag — the cursor becomes a palm and dragging moves the drawing. Releasing ends it. */
  function armHold(ev) {
    clearHold();
    const holdMs = PID.Editor.holdMs;
    if (!isFinite(holdMs) || st.toolName !== 'select' || ev.button !== 0 || st.pointers.size !== 1) return;
    const thr = ev.pointerType === 'touch' ? HOLD_SLOP_TOUCH : HOLD_SLOP;
    const h = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, thr, type: ev.pointerType, held: 0, sx: ev.clientX, sy: ev.clientY };
    // Timed in drawn frames, not with a timer: browsers hand over mouse moves once per frame, so on a busy page a timer
    // can run out before moves that were already made, and a normal drag would turn into a pan.
    let last = performance.now();
    const tick = () => {
      if (st.hold !== h || !st.pointers.has(h.id) || st.pinch) return;
      const now = performance.now();
      h.held += Math.min(now - last, HOLD_FRAME_MS);
      last = now;
      if (h.held < holdMs) { h.raf = requestAnimationFrame(tick); return; }
      st.hold = null;
      const at = st.lastClient || { x: h.x, y: h.y };
      // Hand tool stays on after release; setTool cancels the pending press (a small wobble-drag is restored)
      setTool('pan', { fromHold: true });
      const g = panGesture({ clientX: at.x, clientY: at.y });
      g.hand = true;
      beginGesture(g);
      if (st.svg) st.svg.classList.add('hand-pan');
      showHandBadge(at);
      if (h.type === 'touch' && navigator.vibrate) { try { navigator.vibrate(12); } catch (e) { /* ignore */ } }
    };
    h.raf = requestAnimationFrame(tick);
    st.hold = h;
  }
  const PALM_SVG = '<svg viewBox="0 0 24 24" width="30" height="30" fill="#fff" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11.5V4a1.5 1.5 0 0 1 3 0v7.5M14 11.5V5.5a1.5 1.5 0 0 1 3 0V12M17 12V8.5a1.5 1.5 0 0 1 3 0V15a7 7 0 0 1-7 7h-1.2a7 7 0 0 1-5.6-2.8L3.4 15.5a1.6 1.6 0 0 1 2.4-2.1L8 15.5"/></svg>';
  /** Large palm next to the pointer while the press-and-hold hand is active. */
  function showHandBadge(at) {
    if (!st.wrap) return;
    let b = st.handBadge;
    if (!b) {
      b = st.handBadge = document.createElement('div');
      b.className = 'hand-badge';
      b.innerHTML = PALM_SVG;
      st.wrap.appendChild(b);
    }
    moveHandBadge(at);
    b.classList.add('on');
  }
  function moveHandBadge(at) {
    const b = st.handBadge;
    if (!b || !st.wrap || !at) return;
    b.classList.add('on');
    const r = st.wrap.getBoundingClientRect();
    b.style.transform = `translate(${Math.round(at.x - r.left - 21)}px, ${Math.round(at.y - r.top - 21)}px)`;
  }
  function hideHandBadge() { if (st.handBadge) st.handBadge.classList.remove('on'); }
  function clearHold() {
    if (st.hold) { cancelAnimationFrame(st.hold.raf); st.hold = null; }
  }
  /** A real move cancels a pending hold (the press is a normal drag then); a smaller one starts its time again. */
  function holdMoved(ev) {
    const h = st.hold;
    if (!h || h.id !== ev.pointerId) return;
    if (Math.hypot(ev.clientX - h.x, ev.clientY - h.y) >= h.thr) { clearHold(); return; }
    if (Math.hypot(ev.clientX - h.sx, ev.clientY - h.sy) >= DRAG_PX) { h.sx = ev.clientX; h.sy = ev.clientY; h.held = 0; }
  }

  function onPointerMove(ev) {
    st.lastClient = { x: ev.clientX, y: ev.clientY };
    st.pointerInside = true;
    const p = st.pointers.get(ev.pointerId);
    if (p) { p.x = ev.clientX; p.y = ev.clientY; }
    holdMoved(ev);
    if (st.pinch) { updatePinch(); return; }
    st.pendingMove = ev;
    if (!st.moveRaf) st.moveRaf = requestAnimationFrame(flushMove);
  }
  /** Process the latest pointermove (once per animation frame). */
  function flushMove() {
    if (st.moveRaf) { cancelAnimationFrame(st.moveRaf); st.moveRaf = 0; }
    const ev = st.pendingMove;
    st.pendingMove = null;
    if (!ev || !st.doc) return;
    const ctx = makeCtx(ev);
    emitCursor(ctx.world);
    if (st.gesture) { const g = st.gesture; if (g.hand) moveHandBadge({ x: ev.clientX, y: ev.clientY }); safe(() => g.move(ev, ctx)); return; }
    callTool('pointerMove', ev, ctx);
  }

  function releaseCapture(ev) {
    try { if (st.svg.hasPointerCapture(ev.pointerId)) st.svg.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
  }
  function onPointerUp(ev) {
    clearHold();
    st.pointers.delete(ev.pointerId);
    if (st.pinch) { if (st.pointers.size < 2) st.pinch = null; releaseCapture(ev); return; }
    if (st.pendingMove) flushMove();
    releaseCapture(ev);
    const ctx = makeCtx(ev);
    if (st.gesture) {
      const g = st.gesture;
      st.gesture = null;
      safe(() => g.up(ev, ctx));
      endGesture();
      return;
    }
    if (ev.button === 0 || ev.pointerType !== 'mouse') callTool('pointerUp', ev, ctx);
  }
  function onPointerCancel(ev) {
    clearHold();
    st.pointers.delete(ev.pointerId);
    if (st.pinch && st.pointers.size < 2) st.pinch = null;
    st.pendingMove = null;
    cancelGesture();
    callTool('pointerCancel', ev, makeCtx(ev));
  }
  function onPointerLeave(ev) {
    if (st.gesture || (ev.buttons && st.pointers.size)) return;
    st.pointerInside = false;
    setHover(null);
    emitCursor(null);
    callTool('pointerLeave', ev, null);
  }

  function onWheel(ev) {
    if (!st.doc) return;
    ev.preventDefault();
    let dx = ev.deltaX, dy = ev.deltaY;
    if (ev.deltaMode === 1) { dx *= 16; dy *= 16; } else if (ev.deltaMode === 2) { dx *= st.size.w || 800; dy *= st.size.h || 600; }
    const at = { x: ev.clientX, y: ev.clientY };
    const zoomStep = d => {
      // trackpad pinch sends small fractional deltas; a mouse wheel notch is ~100
      const k = Math.abs(d) < 40 && !Number.isInteger(d) ? 0.012 : 0.0022;
      return PID.clamp(Math.exp(-d * k), 0.5, 2);
    };
    if (ev.ctrlKey || ev.metaKey) { zoomBy(zoomStep(dy), at); return; }
    if (ev.shiftKey) { panBy(-(Math.abs(dx) > Math.abs(dy) ? dx : dy), 0); return; }
    const trackpadScroll = ev.deltaMode === 0 && Math.abs(dx) > 0.5;
    if (settings().wheel === 'pan' || trackpadScroll) { panBy(-dx, -dy); return; }
    zoomBy(zoomStep(dy), at);
  }

  function startPinch() {
    cancelGesture();
    const pts = Array.from(st.pointers.values()).slice(0, 2);
    if (pts.length < 2) return;
    const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    const l = clientToLocal(mid.x, mid.y);
    st.pinch = { d0: Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)), z0: st.view.zoom, w0: localToWorld(l.x, l.y) };
  }
  function updatePinch() {
    const pts = Array.from(st.pointers.values()).slice(0, 2);
    if (pts.length < 2 || !st.pinch) return;
    const P = st.pinch;
    const d = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
    const z = PID.clamp(P.z0 * d / P.d0, ZOOM_MIN, ZOOM_MAX);
    const l = clientToLocal((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
    st.view.zoom = z;
    st.view.x = l.x - P.w0.x * z;
    st.view.y = l.y - P.w0.y * z;
    applyView();
  }

  function onDblClick(ev) {
    if (!st.doc || st.gesture) return;
    ev.preventDefault();
    callTool('dblClick', ev, makeCtx(ev, { hit: true }));
  }

  /* ================================================================================================================
   * Keyboard (app.js owns the window listener and calls Editor.handleKey first)
   * ============================================================================================================== */

  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  function keyCtx(ev) {
    const c = st.lastClient;
    const world = c && st.pointerInside ? screenToWorld(c.x, c.y) : viewCentre();
    return makeCtx(c ? { clientX: c.x, clientY: c.y, shiftKey: ev.shiftKey, altKey: ev.altKey, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, button: 0 } : null, { world, hit: true });
  }

  /** Editor-level keys: active tool first (pipe tool Enter/Escape...), drag cancel, nudges, Space-hold pan.
   *  Returns true when handled (the caller then prevents the default and skips Commands.match). */
  function handleKey(ev) {
    if (!st.inited || !ev || ev.defaultPrevented || ev.isComposing) return false;
    if (UI.isTyping(ev)) return false;
    if (UI.isModalOpen && UI.isModalOpen()) return false;
    if (!ARROWS[ev.key] && st.nudge.timer && ev.key !== 'Shift' && ev.key !== 'Alt') flushNudge();
    if (ev.key === 'Escape' && st.gesture) { cancelGesture(); return true; }
    if (ev.key === 'Escape' && st.find) { closeFind(); return true; }
    const tool = st.tool;
    if (tool && typeof tool.keyDown === 'function') {
      if (safe(() => tool.keyDown(ev, keyCtx(ev)), false)) return true;
    }
    if (!canvasKeyTarget(ev)) return false;
    if ((ev.key === ' ' || ev.code === 'Space') && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (!st.spaceDown) { st.spaceDown = true; applyCursor(); setHint('Drag to pan'); }
      return true;
    }
    if (ARROWS[ev.key] && !ev.ctrlKey && !ev.metaKey) return nudge(ev);
    return false;
  }
  /** Space-pan and arrow nudges only apply when the keys are not meant for a panel (palette / properties lists,
   *  menus, tab strips, a focused button that Space would press). */
  function canvasKeyTarget(ev) {
    const t = ev.target && ev.target.nodeType === 1 ? ev.target : null;
    if (!t || t === document.body || t === document.documentElement) return true;
    if (st.wrap && st.wrap.contains(t)) return true;
    if (t.closest && t.closest('#left-panel, #right-panel, .layers-panel, #menu-root, #modal-root, [role="menu"], [role="tablist"], [role="listbox"]')) return false;
    if ((ev.key === ' ' || ev.code === 'Space') && /^(BUTTON|A|SUMMARY)$/.test(t.tagName)) return false;
    return true;
  }
  function onKeyUp(ev) {
    if ((ev.key === ' ' || ev.code === 'Space') && st.spaceDown) {
      st.spaceDown = false;
      applyCursor();
      setHint(toolHint());
    }
  }
  function onWindowBlur() {
    if (st.spaceDown) { st.spaceDown = false; applyCursor(); }
    if (st.gesture) cancelGesture();
    st.pointers.clear();
    st.pinch = null;
    flushNudge();
  }

  /** Arrow keys: move the selection by one grid step (Shift = 5 steps, Alt = 1 unit); one commit per burst. */
  function nudge(ev) {
    const [ux, uy] = ARROWS[ev.key];
    const items = movableSelection();
    if (!items.length) {
      if (st.selection.length) { toast('Locked items cannot be moved.', 'warn'); return true; }
      panBy(-ux * 60, -uy * 60);
      return true;
    }
    const step = ev.altKey ? 1 : gridSize() * (ev.shiftKey ? 5 : 1);
    const dx = ux * step, dy = uy * step;
    const plan = planTransform(items);
    const patches = [];
    for (const it of plan.others) patches.push({ id: it.id, patch: translatedPatch(it, plan.affected.get(it.id), dx, dy) });
    for (const p of plan.rigid) patches.push({ id: p.id, patch: translatedPatch(p, plan.affected.get(p.id), dx, dy) });
    st.doc.updateMany(patches);
    detachStaticEnds(plan);
    follow(plan.comps, plan.rigidIds);
    redrawOverlay();
    st.nudge.label = `Nudge ${labelFor(items)}`;
    clearTimeout(st.nudge.timer);
    st.nudge.timer = setTimeout(flushNudge, NUDGE_COMMIT_MS);
    return true;
  }
  /** Commit a pending nudge burst now. */
  function flushNudge() {
    if (!st.nudge.timer) return;
    clearTimeout(st.nudge.timer);
    st.nudge.timer = null;
    if (st.doc) st.doc.commit(st.nudge.label || 'Nudge');
  }

  /* ================================================================================================================
   * Local pipe fallbacks — used only while pipes.js (PID.Pipes) is missing or lacks the function
   * ============================================================================================================== */

  /** Keep connected pipe ends on the ports of moved / rotated components with a simple orthogonal fix-up. */
  function fallbackFollow(compIds, exclude) {
    const d = st.doc;
    const moved = new Set(compIds);
    const skip = new Set(exclude || []);
    const patches = [];
    for (const p of d.pipes()) {
      if (skip.has(p.id) || p.locked) continue;
      const atFrom = !!(p.from && moved.has(p.from.item)), atTo = !!(p.to && moved.has(p.to.item));
      if (!atFrom && !atTo) continue;
      let pts = p.points.map(q => [q[0], q[1]]);
      let changed = false;
      const moveEnd = (end, idx) => {
        const comp = d.get(end.item);
        const port = comp && PID.Symbols.port(comp, end.port, defOf(comp));
        if (!port) return;
        const old = pts[idx];
        if (Math.abs(old[0] - port.x) < EPS && Math.abs(old[1] - port.y) < EPS) return;
        if (pts.length >= 3) {
          const nb = pts[idx === 0 ? 1 : pts.length - 2];
          if (Math.abs(old[1] - nb[1]) < EPS) nb[1] = port.y;        // a horizontal end segment stays horizontal
          else if (Math.abs(old[0] - nb[0]) < EPS) nb[0] = port.x;   // a vertical one stays vertical
        }
        pts[idx] = [port.x, port.y];
        changed = true;
      };
      if (atFrom) moveEnd(p.from, 0);
      if (atTo) moveEnd(p.to, pts.length - 1);
      if (!changed) continue;
      if (pts.length === 2) {
        const [a, b] = pts;
        if (Math.abs(a[0] - b[0]) > EPS && Math.abs(a[1] - b[1]) > EPS) {
          // a straight run that is no longer straight: keep it orthogonal with a dog-leg
          if (Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])) {
            const mx = clean(G.snap((a[0] + b[0]) / 2, gridSize()));
            pts = [a, [mx, a[1]], [mx, b[1]], b];
          } else {
            const my = clean(G.snap((a[1] + b[1]) / 2, gridSize()));
            pts = [a, [a[0], my], [b[0], my], b];
          }
        }
      }
      patches.push({ id: p.id, patch: { points: pts } });
    }
    if (patches.length) d.updateMany(patches);
  }

  /** Nearest axis-aligned pipe segment within INLINE_PX of `world`: {pipeId, seg, x, y, horizontal} | null. */
  function localFindInline(world) {
    const r = px(INLINE_PX);
    let best = null;
    for (const p of st.doc.pipes()) {
      if (PID.isLocked(p, st.doc)) continue;
      const pts = p.points;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const horizontal = Math.abs(a[1] - b[1]) < EPS, vertical = Math.abs(a[0] - b[0]) < EPS;
        if (horizontal === vertical) continue; // diagonal or zero-length
        const q = G.distToSegment(world, a, b);
        if (q.d <= r && (!best || q.d < best.d)) best = { d: q.d, pipeId: p.id, seg: i - 1, x: q.x, y: q.y, horizontal };
      }
    }
    return best ? { pipeId: best.pipeId, seg: best.seg, x: best.x, y: best.y, horizontal: best.horizontal } : null;
  }

  /** Split a pipe at an inline component: the upstream part ends on the nearer port, a new pipe starts at the other. */
  function localInsertInline(compId, target) {
    const d = st.doc;
    const comp = d.get(compId), pipe = d.get(target.pipeId);
    if (!comp || !pipe || pipe.type !== 'pipe') return false;
    const ports = PID.Symbols.portsWorld(comp, defOf(comp));
    const pts = pipe.points, s = target.seg;
    if (ports.length < 2 || s < 0 || s >= pts.length - 1) return false;
    const a = pts[s], b = pts[s + 1];
    const ux = Math.sign(b[0] - a[0]), uy = Math.sign(b[1] - a[1]);
    const along = q => (q.x - a[0]) * ux + (q.y - a[1]) * uy;
    let pIn = ports[0], pOut = ports[1];
    if (along(pIn) > along(pOut)) { const t = pIn; pIn = pOut; pOut = t; }
    const len = (b[0] - a[0]) * ux + (b[1] - a[1]) * uy;
    if (along(pIn) < 1 || along(pOut) > len - 1) return false;
    const arrow = pipe.arrow || 'none';
    const arrows = { none: ['none', 'none'], end: ['none', 'end'], start: ['start', 'none'], both: ['start', 'end'], mid: ['mid', 'mid'] }[arrow] || ['none', 'none'];
    const oldTo = pipe.to ? Object.assign({}, pipe.to) : null;
    const first = pts.slice(0, s + 1).map(q => [q[0], q[1]]).concat([[pIn.x, pIn.y]]);
    const second = [[pOut.x, pOut.y]].concat(pts.slice(s + 1).map(q => [q[0], q[1]]));
    const copy = PID.clone(pipe);
    delete copy.id;
    Object.assign(copy, { points: second, from: { item: compId, port: pOut.id }, to: oldTo, arrow: arrows[1], locked: false });
    d.update(pipe.id, { points: first, to: { item: compId, port: pIn.id }, arrow: arrows[0] });
    d.add(copy, { index: d.indexOf(pipe.id) + 1 });
    return true;
  }

  /* ================================================================================================================
   * Ghost preview (place tool, drag & drop) and placement
   * ============================================================================================================== */

  const ghost = { key: '', wrap: null, hl: null };

  function showGhost(item, target) {
    const g = ov('ghost');
    const key = [item.symbol, item.rot, item.flipX, item.flipY, item.scale, item.tag].join('|');
    if (!ghost.wrap || !ghost.wrap.isConnected || ghost.key !== key) {
      clearLayer(g);
      const el = PID.Render.buildComponent(Object.assign({}, item, { x: 0, y: 0 }), st.doc, { hit: false });
      el.removeAttribute('data-id');
      el.classList.add('ghost');
      ghost.hl = S('path', { class: 'inline-target', d: '', fill: 'none', 'stroke-linecap': 'round' });
      ghost.wrap = S('g', { class: 'ghost-wrap' }, [el]);
      g.append(ghost.hl, ghost.wrap);
      ghost.key = key;
    }
    ghost.wrap.setAttribute('transform', `translate(${f(item.x)} ${f(item.y)})`);
    let d = '';
    const pipe = target && st.doc.get(target.pipeId);
    if (pipe && pipe.points[target.seg + 1]) d = polyPathD([pipe.points[target.seg], pipe.points[target.seg + 1]]);
    ghost.hl.setAttribute('d', d);
    ghost.hl.setAttribute('stroke-width', f(px(9)));
  }
  function hideGhost() {
    clearLayer(ov('ghost'));
    ghost.wrap = null; ghost.hl = null; ghost.key = '';
  }

  /** Tag the next placed instance of `def` will get (shown on the ghost). */
  function previewTag(def) {
    if (!def || !st.doc) return '';
    if (def.instrument) return PID.Model.instrumentTag(PID.Symbols.mergedProps(def, {}).fn || '', st.doc.nextLoop());
    return def.tagPrefix ? st.doc.nextTag(def.tagPrefix) : '';
  }

  /** Inline insertion target for a component-like item near `world` (pipes.js, else a local search). */
  function findInlineTarget(item, world) {
    const fn = pipesFn('findInlineTarget');
    const t = fn ? safe(() => fn(item), null) : localFindInline(world);
    return t && st.doc.get(t.pipeId) ? t : null;
  }

  /** Align an inline component with a pipe segment: port line on the segment, ports[0] upstream, centred on the
   *  (snapped) pointer. Returns the aligned item, or null when the segment is not axis-aligned or too short. */
  function alignInline(item, target, along) {
    const pipe = st.doc.get(target.pipeId);
    const pts = pipe && pipe.points;
    if (!pts || !(target.seg >= 0) || target.seg >= pts.length - 1) return null;
    const a = pts[target.seg], b = pts[target.seg + 1];
    const horizontal = Math.abs(a[1] - b[1]) < EPS, vertical = Math.abs(a[0] - b[0]) < EPS;
    if (horizontal === vertical) return null;
    const def = defOf(item);
    const rot = horizontal ? (b[0] >= a[0] ? 0 : 180) : (b[1] >= a[1] ? 90 : 270);
    const ps = PID.Symbols.portsWorld(Object.assign({}, item, { x: 0, y: 0, rot }), def);
    if (ps.length < 2) return null;
    const mid = { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 };
    const half = horizontal ? Math.abs(ps[1].x - ps[0].x) / 2 : Math.abs(ps[1].y - ps[0].y) / 2;
    const lo = horizontal ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
    const hi = horizontal ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
    const stub = 2;
    if (hi - lo < 2 * half + 2 * stub) return null;
    const t = PID.clamp(horizontal ? along.x : along.y, lo + half + stub, hi - half - stub);
    return Object.assign({}, item, {
      rot,
      x: clean(horizontal ? t - mid.x : a[0] - mid.x),
      y: clean(horizontal ? a[1] - mid.y : t - mid.y),
    });
  }

  /** Where a symbol would land for the pointer at `world`: {item, target, def}. o: {rot, flipX, flipY, alt, tag}. */
  function placement(symbolId, world, o = {}) {
    const def = st.doc.symbolDef(symbolId);
    const p = gridPt(world, o.alt);
    let item = PID.Model.component(symbolId, p.x, p.y, { rot: +o.rot || 0, flipX: !!o.flipX, flipY: !!o.flipY });
    item.tag = o.tag || '';
    let target = null;
    if (def.inline && !o.alt && (def.ports || []).length >= 2) {
      const t = findInlineTarget(item, world);
      const aligned = t && alignInline(item, t, p);
      if (aligned) { item = aligned; target = t; }
    }
    return { item, target, def, alt: !!o.alt };
  }

  /** Add the component of a placement (splitting the pipe for inline targets) with one commit, and select it. */
  function commitPlacement(pl, plain) {
    const d = st.doc;
    const src = pl.item;
    const it = d.addNew(PID.Model.component(src.symbol, src.x, src.y, { rot: src.rot, flipX: src.flipX, flipY: src.flipY }));
    if (!it) return null;
    let inline = false;
    if (pl.target) {
      const fn = pipesFn('insertInline');
      inline = fn ? safe(() => fn(it.id, pl.target) !== false, false) : safe(() => localInsertInline(it.id, pl.target), false);
    }
    d.commit(inline ? `Insert ${pl.def.name} into line` : `Add ${pl.def.name}`);
    const under = !pl.target && !pl.alt && pipesFn('findInlineTarget');
    if (under && safe(() => under(it, { locked: true }), null)) toast(`The line here is locked, so ${it.tag || pl.def.name} is not connected to it.`, 'warn');
    select([it.id]);
    // the detailed reactor comes with its nozzle headers, as a second undo step: Ctrl+Z leaves the bare reactor
    const dress = PID.Properties && PID.Properties.dressReactor;
    if (dress && !plain) safe(() => dress(it.id));
    return it;
  }

  /* ---------------------------------------------- place tool ------------------------------------------------ */

  const place = { plain: false, symbol: null, def: null, rot: 0, flipX: false, flipY: false, tag: '', last: null };
  const norm360 = a => ((Math.round(+a || 0) % 360) + 360) % 360;
  const isKey = (ev, letter) => (ev.key || '').toLowerCase() === letter || ev.code === 'Key' + letter.toUpperCase();

  function updatePlaceGhost(world, alt) {
    if (!place.symbol || !world) return;
    const pl = placement(place.symbol, world, { rot: place.rot, flipX: place.flipX, flipY: place.flipY, alt, tag: place.tag });
    place.last = { world, alt };
    showGhost(pl.item, pl.target);
    setHint(pl.target ? `Click to insert ${place.def.name} into the line · Alt = place without splitting · Esc cancels` : PlaceTool.hint());
  }
  function refreshPlaceGhost() {
    if (place.last) updatePlaceGhost(place.last.world, place.last.alt);
  }

  const PlaceTool = {
    cursor: 'crosshair',
    hint() {
      return place.def ? `Click to place ${place.def.name} · R / Shift+R rotate · X / Y flip · Shift+click places several · Alt = no snap · Esc cancels` : '';
    },
    activate(opts) {
      place.symbol = opts.symbol;
      place.plain = !!opts.plain;
      place.def = st.doc.symbolDef(opts.symbol);
      place.rot = norm360(opts.rot);
      place.flipX = !!opts.flipX;
      place.flipY = !!opts.flipY;
      place.tag = previewTag(place.def);
      place.last = null;
      if (st.pointerInside && st.lastClient) updatePlaceGhost(screenToWorld(st.lastClient.x, st.lastClient.y), false);
    },
    deactivate() { hideGhost(); place.symbol = null; place.def = null; place.last = null; },
    pointerMove(ev, ctx) { updatePlaceGhost(ctx.world, ctx.alt); },
    pointerLeave() { hideGhost(); place.last = null; },
    pointerDown(ev, ctx) {
      if (!place.symbol) return;
      const pl = placement(place.symbol, ctx.world, { rot: place.rot, flipX: place.flipX, flipY: place.flipY, alt: ctx.alt });
      const it = commitPlacement(pl, place.plain);
      if (!it) return;
      if (ctx.shift) {
        place.tag = previewTag(place.def);
        updatePlaceGhost(ctx.world, ctx.alt);
      } else {
        setTool('select');
      }
    },
    keyDown(ev) {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
      if (ev.key === 'Escape') { setTool('select'); return true; }
      if (isKey(ev, 'r')) { place.rot = norm360(place.rot + (ev.shiftKey ? -90 : 90)); refreshPlaceGhost(); return true; }
      if (isKey(ev, 'x') && !ev.shiftKey) { place.flipX = !place.flipX; refreshPlaceGhost(); return true; }
      if (isKey(ev, 'y') && !ev.shiftKey) { place.flipY = !place.flipY; refreshPlaceGhost(); return true; }
      return false;
    },
  };

  /** Arm the place tool for a symbol (palette click). */
  function startPlacing(symbolId, opts = {}) {
    if (!st.inited || !st.doc) return false;
    if (!PID.Symbols.get(symbolId) && st.doc.symbolDef(symbolId).missing) {
      toast(`Unknown component "${symbolId}".`, 'error');
      return false;
    }
    return setTool('place', Object.assign({}, opts, { symbol: symbolId }));
  }

  /** Place a symbol at a client point (HTML5 drop, "place at view centre"). Returns the new component or null. */
  function dropSymbol(symbolId, clientX, clientY, opts = {}) {
    if (!st.inited || !st.doc) return null;
    if (!PID.Symbols.get(symbolId) && st.doc.symbolDef(symbolId).missing) {
      toast(`Unknown component "${symbolId}".`, 'error');
      return null;
    }
    clearDropState();
    flushNudge();
    closeEditor(true);
    if (st.toolName === 'place') setTool('select');
    const pl = placement(symbolId, screenToWorld(clientX, clientY), { alt: !!opts.alt });
    const it = commitPlacement(pl);
    focusCanvas();
    return it;
  }

  /* ---------------------------------------------- HTML5 drag & drop ----------------------------------------- */

  function dropTypesOk(dt) {
    const types = dt ? Array.from(dt.types || []) : [];
    return types.indexOf(MIME) >= 0 || types.indexOf('text/plain') >= 0;
  }
  function onDocDragStart(ev) {
    st.dragSymbol = null;
    st.dragTag = null;
    if (ev.defaultPrevented || !ev.dataTransfer) return;
    let id = '';
    try { id = ev.dataTransfer.getData(MIME) || ''; } catch (e) { id = ''; }
    if (!id) {
      let t = '';
      try { t = ev.dataTransfer.getData('text/plain') || ''; } catch (e) { t = ''; }
      const m = /^pid-symbol:(.+)$/.exec(t.trim());
      if (m) id = m[1];
    }
    if (id && PID.Symbols.get(id)) st.dragSymbol = id;
  }
  function onDocDragEnd() {
    st.dragSymbol = null;
    st.dragTag = null;
    clearDropState();
  }
  function onDragOver(ev) {
    if (!st.doc || !dropTypesOk(ev.dataTransfer)) return;
    ev.preventDefault();
    try { ev.dataTransfer.dropEffect = 'copy'; } catch (e) { /* read-only in some phases */ }
    st.wrap.classList.add('drop-target');
    st.lastClient = { x: ev.clientX, y: ev.clientY };
    const id = st.dragSymbol;
    if (!id) return;
    const def = PID.Symbols.get(id);
    if (!def) return;
    if (st.dragTag === null || st.dragTag === undefined) st.dragTag = previewTag(def);
    const pl = placement(id, screenToWorld(ev.clientX, ev.clientY), { alt: ev.altKey, tag: st.dragTag });
    showGhost(pl.item, pl.target);
    setHint(pl.target ? `Drop to insert ${def.name} into the line` : `Drop to place ${def.name}`);
    st.dropHint = true;
  }
  function onDragLeave(ev) {
    if (ev.relatedTarget && st.wrap.contains(ev.relatedTarget)) return;
    clearDropState();
  }
  function clearDropState() {
    if (!st.wrap) return;
    st.wrap.classList.remove('drop-target');
    if (st.toolName !== 'place') hideGhost();
    // the drag hint ('Drop to place …') must not outlive the drag
    if (st.dropHint) { st.dropHint = false; setHint(toolHint()); }
  }
  function onDrop(ev) {
    const dt = ev.dataTransfer;
    if (!dt) return;
    let id = '';
    try { id = dt.getData(MIME) || ''; } catch (e) { id = ''; }
    if (!id) {
      let t = '';
      try { t = dt.getData('text/plain') || ''; } catch (e) { t = ''; }
      const m = /^pid-symbol:(.+)$/.exec(t.trim());
      if (m) id = m[1];
    }
    clearDropState();
    st.dragSymbol = null;
    st.dragTag = null;
    if (!id) return;
    ev.preventDefault();
    dropSymbol(id, ev.clientX, ev.clientY, { alt: ev.altKey });
  }

  /* ================================================================================================================
   * Inline editors (HTML controls over the canvas, in #canvas-html-overlay)
   * ============================================================================================================== */

  const TEXT_FONT = 'Arial, Helvetica, sans-serif';

  function worldToOverlay(x, y) {
    const r = st.html.getBoundingClientRect();
    const s = worldToScreen(x, y);
    return { x: s.x - r.left, y: s.y - r.top };
  }

  /** Open an inline editor (one at a time). spec: {kind, id?, el, focusEl?, hide?: 'item'|'label', multiline?,
   *  select?: bool, hint?, position(), commit(), cancel?()}. Enter (Ctrl+Enter when multiline) or a click outside
   *  commits, Escape cancels. */
  function openEditor(spec) {
    closeEditor(true);
    if (st.gesture) cancelGesture();
    st.editor = spec;
    spec.el.classList.add('pid-inline');
    st.html.appendChild(spec.el);
    if (spec.id && spec.hide) {
      const el = elementFor(spec.id);
      if (el) el.classList.add(spec.hide === 'label' ? 'editing-label' : 'editing');
    }
    safe(() => spec.position());
    spec.el.addEventListener('keydown', ev => onEditorKey(ev, spec));
    spec.el.addEventListener('focusout', ev => {
      if (ev.relatedTarget && spec.el.contains(ev.relatedTarget)) return;
      setTimeout(() => { if (st.editor === spec && !spec.el.contains(document.activeElement)) closeEditor(true); }, 0);
    });
    spec.el.addEventListener('pointerdown', ev => ev.stopPropagation());
    spec.el.addEventListener('wheel', ev => { ev.preventDefault(); st.svg.dispatchEvent(new WheelEvent('wheel', ev)); }, { passive: false });
    const fe = spec.focusEl || spec.el;
    try { fe.focus({ preventScroll: true }); } catch (e) { fe.focus(); }
    if (spec.select !== false && typeof fe.select === 'function') fe.select();
    else if (typeof fe.setSelectionRange === 'function') { const n = fe.value.length; fe.setSelectionRange(n, n); }
    setStatus(spec.hint || (spec.multiline ? 'Ctrl+Enter or click outside to finish · Enter adds a line · Esc cancels' : 'Enter or click outside to finish · Esc cancels'));
    return spec;
  }
  function onEditorKey(ev, spec) {
    if (ev.isComposing) return;
    if (ev.key === 'Escape') { ev.preventDefault(); closeEditor(false); }
    else if (ev.key === 'Enter' && (!spec.multiline || ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); closeEditor(true); }
    else if (ev.key === 'Tab' && spec.kind !== 'instrument') { ev.preventDefault(); closeEditor(true); }
    ev.stopPropagation(); // typing never reaches the global shortcuts
  }
  /** Close the open inline editor, committing (true) or discarding (false). */
  function closeEditor(commit) {
    const ed = st.editor;
    if (!ed) return false;
    st.editor = null;
    if (ed.id) { const el = elementFor(ed.id); if (el) el.classList.remove('editing', 'editing-label'); }
    const hadFocus = ed.el.contains(document.activeElement);
    if (commit) safe(() => ed.commit());
    else if (ed.cancel) safe(() => ed.cancel());
    ed.el.remove();
    if (hadFocus) focusCanvas();
    st.lastHint = null;
    setStatus(toolHint());
    redrawOverlay();
    return true;
  }
  /** Drop the editor without committing or cancelling (the document it edited was replaced). */
  function dropEditor() {
    const ed = st.editor;
    if (!ed) return;
    st.editor = null;
    ed.el.remove();
  }
  function positionEditor() {
    if (st.editor) safe(() => st.editor.position());
  }

  /** Text editor for an existing text item (cfg.id) or a new text at (cfg.x, cfg.y). WYSIWYG: same font, size,
   *  anchor and rotation as the rendered text. cfg.onCommit(value) receives the text without trailing blanks. */
  function openTextEditor(cfg) {
    const ta = UI.el('textarea', { class: 'pid-text-editor', spellcheck: 'false', wrap: 'off', rows: '1', 'aria-label': 'Text' });
    ta.value = cfg.text || '';
    const spec = {
      kind: 'text', id: cfg.id || null, el: ta, hide: cfg.id ? 'item' : null, multiline: true, select: cfg.selectAll !== false,
      position() {
        const size = cfg.size;
        const k = Math.max(st.view.zoom, 9 / size); // never smaller than 9 px on screen
        const lines = ta.value.split('\n');
        const wWorld = Math.max(size * 0.5, ...lines.map(l => PID.textWidth(l, size, cfg.bold)));
        const w = Math.ceil(wWorld * k + Math.max(8, size * k * 0.8));
        const h = Math.ceil(lines.length * size * 1.25 * k) + 1;
        const a = worldToOverlay(cfg.x, cfg.y);
        const left = cfg.anchor === 'middle' ? a.x - w / 2 : cfg.anchor === 'end' ? a.x - w : a.x;
        Object.assign(ta.style, {
          left: `${f(left, 1)}px`, top: `${f(a.y, 1)}px`, width: `${w}px`, height: `${h}px`,
          font: `${cfg.italic ? 'italic ' : ''}${cfg.bold ? 'bold ' : ''}${f(size * k, 2)}px/1.25 ${TEXT_FONT}`,
          textAlign: cfg.anchor === 'middle' ? 'center' : cfg.anchor === 'end' ? 'right' : 'left',
          color: cfg.color || '#000000',
          transformOrigin: `${f(a.x - left, 1)}px 0px`,
          transform: cfg.rot ? `rotate(${f(cfg.rot)}deg)` : '',
        });
      },
      commit() { cfg.onCommit(ta.value.replace(/\s+$/, '')); },
      cancel() { if (cfg.onCancel) cfg.onCancel(); },
    };
    ta.addEventListener('input', () => spec.position());
    return openEditor(spec);
  }

  function editText(id, opts = {}) {
    const it = st.doc.get(id);
    if (!it || it.type !== 'text') return false;
    return !!openTextEditor({
      id, x: it.x, y: it.y, text: it.text, size: +it.size || 12, bold: it.bold, italic: it.italic,
      anchor: it.anchor, rot: +it.rot || 0, color: it.color, selectAll: opts.selectAll !== false,
      onCommit(val) {
        const cur = st.doc.get(id);
        if (!cur) return;
        if (!val.trim()) {
          if (PID.isLocked(cur, st.doc)) { toast('A locked text cannot be deleted.', 'warn'); return; }
          st.doc.remove([id]);
          st.doc.commit('Delete text');
          return;
        }
        if (val !== cur.text) { st.doc.update(id, { text: val }); st.doc.commit('Edit text'); }
      },
    });
  }

  /** Start a new text at a world point; it is added on commit (an empty text adds nothing). */
  function newText(p, opts = {}) {
    return openTextEditor({
      id: null, x: p.x, y: p.y, text: '', size: 12, bold: false, italic: false, anchor: 'start', rot: 0, color: null,
      onCommit(val) {
        if (!val.trim()) return;
        const it = st.doc.addNew(PID.Model.text(p.x, p.y, val));
        st.doc.commit('Add text');
        if (!opts.keepTool && st.toolName === 'text') setTool('select');
        select([it.id]);
      },
    });
  }

  /** Single-line input centred / anchored at a world point (tags, line numbers). */
  function labelInput(cfg) {
    const input = UI.el('input', {
      class: 'pid-tag-editor', type: 'text', spellcheck: 'false', autocomplete: 'off',
      'aria-label': cfg.ariaLabel || 'Label', placeholder: cfg.placeholder || '',
    });
    input.value = cfg.value || '';
    const spec = {
      kind: cfg.kind, id: cfg.id, el: input, hide: cfg.hide || 'label',
      position() {
        const k = Math.max(st.view.zoom, 1.1);
        const g = cfg.geometry(input.value); // {x, y (middle), anchor}
        const w = Math.max(64, Math.ceil((PID.textWidth(input.value || cfg.placeholder || 'MMMM', 10) + 8) * k + 12));
        const h = Math.ceil(12 * k + 8);
        const a = worldToOverlay(g.x, g.y);
        const left = g.anchor === 'start' ? a.x - 6 : g.anchor === 'end' ? a.x - w + 6 : a.x - w / 2;
        Object.assign(input.style, {
          left: `${f(left, 1)}px`, top: `${f(a.y - h / 2, 1)}px`, width: `${w}px`, height: `${h}px`,
          font: `${f(10 * k, 2)}px/1 ${TEXT_FONT}`, textAlign: g.anchor === 'start' ? 'left' : g.anchor === 'end' ? 'right' : 'center',
        });
      },
      commit() { cfg.onCommit(input.value.trim()); },
    };
    input.addEventListener('input', () => spec.position());
    return openEditor(spec);
  }

  function editComponentTag(id) {
    const it = st.doc.get(id);
    if (!it || it.type !== 'component') return false;
    const def = defOf(it);
    if (def.instrument) return editInstrumentTag(id);
    return !!labelInput({
      kind: 'tag', id, value: it.tag, ariaLabel: 'Tag', placeholder: def.tagPrefix ? `${def.tagPrefix}-101` : 'TAG',
      geometry(val) {
        const cur = st.doc.get(id) || it;
        const L = PID.Model.componentLabel(Object.assign({}, cur, { showTag: true, showDesc: false, tag: val || 'M' }), def);
        return { x: L.x, y: L.y + L.lineHeight / 2, anchor: L.anchor };
      },
      onCommit(val) {
        const cur = st.doc.get(id);
        if (!cur || val === (cur.tag || '')) return;
        const dup = val && st.doc.items.some(o => o !== cur && o.tag === val);
        st.doc.update(id, { tag: val, showTag: val ? true : cur.showTag });
        st.doc.commit(val ? `Tag ${val}` : `Clear tag of ${defOf(cur).name}`);
        if (dup) toast(`Tag ${val} is also used by another item.`, 'warn');
      },
    });
  }

  /** Small popover with the function letters and the loop number of an instrument bubble. */
  function editInstrumentTag(id) {
    const it = st.doc.get(id);
    if (!it) return false;
    const def = defOf(it);
    const fn = UI.el('input', { class: 'input input-sm mono', type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: '8', 'aria-label': 'Function letters', placeholder: 'FIC' });
    const loop = UI.el('input', { class: 'input input-sm mono', type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: '12', 'aria-label': 'Loop number', placeholder: '101' });
    fn.value = (it.props && it.props.fn) || '';
    loop.value = (it.props && it.props.loop) || '';
    fn.addEventListener('input', () => {
      const s = fn.selectionStart, e = fn.selectionEnd;
      fn.value = fn.value.toUpperCase().replace(/[^A-Z]/g, '');
      try { fn.setSelectionRange(s, e); } catch (err) { /* ignore */ }
    });
    const box = UI.el('div', { class: 'pid-inst-editor', role: 'group', 'aria-label': 'Instrument tag' },
      UI.el('label', { class: 'pid-inst-field' }, UI.el('span', null, 'Function'), fn),
      UI.el('span', { class: 'pid-inst-dash', 'aria-hidden': 'true' }, '–'),
      UI.el('label', { class: 'pid-inst-field' }, UI.el('span', null, 'Loop'), loop));
    return !!openEditor({
      kind: 'instrument', id, el: box, focusEl: fn, hint: 'Function letters and loop number · Enter or click outside to finish · Esc cancels',
      position() {
        const cur = st.doc.get(id) || it;
        const b = PID.Symbols.bboxWorld(cur, def);
        const r = worldToOverlay(b.x + b.w, b.y + b.h / 2);
        const l = worldToOverlay(b.x, b.y + b.h / 2);
        const bw = box.offsetWidth || 190, bh = box.offsetHeight || 52;
        let left = r.x + 10;
        if (left + bw > st.html.clientWidth - 8) left = Math.max(8, l.x - 10 - bw);
        const top = PID.clamp(r.y - bh / 2, 8, Math.max(8, st.html.clientHeight - bh - 8));
        box.style.left = `${f(left, 1)}px`;
        box.style.top = `${f(top, 1)}px`;
      },
      commit() {
        const cur = st.doc.get(id);
        if (!cur) return;
        const f2 = fn.value.trim().toUpperCase(), l2 = loop.value.trim();
        if (f2 === String(cur.props.fn || '') && l2 === String(cur.props.loop || '')) return;
        st.doc.update(id, { props: { fn: f2, loop: l2 } });
        st.doc.commit(`Tag ${PID.Model.instrumentTag(f2, l2) || 'instrument'}`);
        const tag = st.doc.get(id).tag;
        if (tag && st.doc.items.some(o => o.id !== id && o.tag === tag)) toast(`Tag ${tag} is also used by another item.`, 'warn');
      },
    });
  }

  function editPipeLabel(id, world) {
    const it = st.doc.get(id);
    if (!it || it.type !== 'pipe') return false;
    // anchor: the rendered label when there is one, else the point of the pipe nearest to the double-click
    let at = null;
    const el = elementFor(id);
    const lab = el && it.lineNo && it.showLabel !== false ? el.querySelector('.label') : null;
    if (lab) {
      const r = lab.getBoundingClientRect();
      if (r.width || r.height) at = screenToWorld(r.left + r.width / 2, r.top + r.height / 2);
    }
    if (!at) {
      const pts = it.points;
      const w = world || boxCentre(G.bboxOfPoints(pts));
      let best = null;
      for (let i = 1; i < pts.length; i++) { const q = G.distToSegment(w, pts[i - 1], pts[i]); if (!best || q.d < best.d) best = q; }
      at = best ? { x: best.x, y: best.y - 10 } : w;
    }
    return !!labelInput({
      kind: 'lineNo', id, value: it.lineNo, ariaLabel: 'Line number', placeholder: '2"-P-101-A1',
      geometry: () => ({ x: at.x, y: at.y, anchor: 'middle' }),
      onCommit(val) {
        const cur = st.doc.get(id);
        if (!cur || val === (cur.lineNo || '')) return;
        st.doc.update(id, { lineNo: val, showLabel: val ? true : cur.showLabel });
        st.doc.commit(val ? `Line number ${val}` : 'Clear line number');
      },
    });
  }

  function editShapeLabel(id) {
    const it = st.doc.get(id);
    if (!it || it.type !== 'shape') return false;
    const ta = UI.el('textarea', { class: 'pid-text-editor pid-shape-label-editor', spellcheck: 'false', wrap: 'off', rows: '1', 'aria-label': 'Label' });
    ta.value = it.label || '';
    const spec = {
      kind: 'shapeLabel', id, el: ta, hide: 'label', multiline: true,
      position() {
        const cur = st.doc.get(id) || it;
        const k = Math.max(st.view.zoom, 1.1);
        const lines = ta.value.split('\n');
        const w = Math.max(60, Math.ceil(Math.max(...lines.map(l => PID.textWidth(l || 'M', 10))) * k + 16));
        const h = Math.ceil(lines.length * 12 * k + 2);
        const c = worldToOverlay(cur.x + cur.w / 2, cur.y + cur.h / 2);
        Object.assign(ta.style, {
          left: `${f(c.x - w / 2, 1)}px`, top: `${f(c.y - h / 2, 1)}px`, width: `${w}px`, height: `${h}px`,
          font: `${f(10 * k, 2)}px/1.2 ${TEXT_FONT}`, textAlign: 'center', color: cur.color || '#000000',
        });
      },
      commit() {
        const cur = st.doc.get(id);
        const val = ta.value.replace(/\s+$/, '');
        if (!cur || val === (cur.label || '')) return;
        st.doc.update(id, { label: val });
        st.doc.commit(val ? 'Edit label' : 'Clear label');
      },
    };
    ta.addEventListener('input', () => spec.position());
    return !!openEditor(spec);
  }

  async function editBlock(id) {
    const it = st.doc.get(id);
    if (!it || it.type !== 'block') return false;
    const isNote = it.kind !== 'equipmentTable';
    const fields = [{ key: 'title', label: 'Title', type: 'text', placeholder: isNote ? 'NOTES' : 'EQUIPMENT LIST' }];
    if (isNote) fields.push({ key: 'text', label: 'Notes', type: 'textarea', rows: 8, hint: 'One note per line. Ctrl+Enter applies.' });
    const v = await UI.form({
      title: isNote ? 'Edit note' : 'Equipment table', fields, values: { title: it.title, text: it.text }, okLabel: 'Apply',
      description: isNote ? '' : 'The table lists the equipment of the drawing automatically; only its title can be changed here.',
    });
    if (!v || !st.doc.has(id)) return false;
    const patch = { title: String(v.title || '') };
    if (isNote) patch.text = String(v.text || '');
    st.doc.update(id, patch);
    return st.doc.commit(isNote ? 'Edit note' : 'Edit table title');
  }

  /** Double-click / F2 on an item: edit its text, tag, line number or label. */
  function editTarget(t, ctx) {
    const it = t && t.item;
    if (!it || !st.doc.has(it.id)) return false;
    if (!isSelected(it.id)) select([it.id]);
    switch (it.type) {
      case 'text': return editText(it.id);
      case 'component': return editComponentTag(it.id);
      case 'pipe': {
        const fn = pipesFn('onDblClick');
        if (fn && t.kind !== 'label' && safe(() => fn(it.id, ctx), false)) return true;
        return editPipeLabel(it.id, ctx && ctx.world);
      }
      case 'shape': return editShapeLabel(it.id);
      case 'block': editBlock(it.id); return true;
      default: return false;
    }
  }
  function editSelectionLabel() {
    const items = selectedItems();
    if (items.length !== 1) return false;
    const it = items[0];
    const b = itemBox(it);
    return editTarget({ kind: 'item', id: it.id, item: it }, { world: b ? boxCentre(b) : viewCentre() });
  }

  /* ================================================================================================================
   * Text & shape tools
   * ============================================================================================================== */

  const TextTool = {
    cursor: 'text',
    hint: 'Click to add text · click a text to edit it · Ctrl+Enter or click outside to finish · Shift+click keeps the tool',
    pointerDown(ev, ctx) {
      const t = ctx.target;
      if ((t.kind === 'item' || t.kind === 'label') && t.item && t.item.type === 'text') {
        select([t.id]);
        editText(t.id, { selectAll: false });
        return;
      }
      newText(gridPt(ctx.world, ctx.alt), { keepTool: ctx.shift });
    },
    keyDown(ev) {
      if (ev.key === 'Escape') { setTool('select'); return true; }
      return false;
    },
  };

  const SHAPES = {
    rect: { w: 160, h: 100, dash: 'dashdot', name: 'rectangle', alt: 'square' },
    ellipse: { w: 100, h: 60, dash: 'dashed', name: 'ellipse', alt: 'circle' },
    line: { w: 100, h: 0, dash: '', name: 'line', alt: '45° steps' },
  };

  function shapeGeom(kind, p0, P, shift) {
    if (kind === 'line') {
      if (shift) P = constrain45(p0, P);
      return { x: p0.x, y: p0.y, w: clean(P.x - p0.x), h: clean(P.y - p0.y) };
    }
    let dx = P.x - p0.x, dy = P.y - p0.y;
    if (shift) { const s = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * s; dy = Math.sign(dy || 1) * s; }
    return { x: clean(Math.min(p0.x, p0.x + dx)), y: clean(Math.min(p0.y, p0.y + dy)), w: clean(Math.abs(dx)), h: clean(Math.abs(dy)) };
  }

  function addShape(kind, x, y, w, h, keepTool) {
    const D = SHAPES[kind];
    const it = st.doc.addNew(PID.Model.shape(kind, x, y, w, h, { dash: D.dash }));
    if (!it) return null;
    st.doc.commit(`Add ${D.name}`);
    if (!keepTool) setTool('select');
    select([it.id]);
    return it;
  }

  function shapeGesture(kind, p0) {
    const D = SHAPES[kind];
    let geo = null;
    const draw = () => {
      const g = ov('ghost');
      clearLayer(g);
      if (!geo) return;
      const el = PID.Render.buildShape(PID.Model.shape(kind, geo.x, geo.y, geo.w, geo.h, { dash: D.dash }), { hit: false });
      el.removeAttribute('data-id');
      el.classList.add('ghost', 'ghost-shape');
      g.appendChild(el);
    };
    return {
      cursor: 'crosshair',
      move(ev, ctx) {
        geo = shapeGeom(kind, p0, gridPt(ctx.world, ctx.alt), ctx.shift);
        draw();
        const size = kind === 'line' ? `${f(Math.hypot(geo.w, geo.h), 1)} long` : `${f(geo.w, 1)} × ${f(geo.h, 1)}`;
        setStatus(`${D.name.replace(/^./, c => c.toUpperCase())} ${size} · Shift = ${D.alt} · Alt = no snap · Esc cancels`);
      },
      redraw: draw,
      up(ev, ctx) {
        clearLayer(ov('ghost'));
        if (!geo || (Math.abs(geo.w) < 2 && Math.abs(geo.h) < 2)) return;
        addShape(kind, geo.x, geo.y, geo.w, geo.h, false);
      },
      cancel() { clearLayer(ov('ghost')); },
    };
  }

  function shapeTool(kind) {
    const D = SHAPES[kind];
    return {
      cursor: 'crosshair',
      hint: `Drag to draw a${kind === 'ellipse' ? 'n' : ''} ${D.name} (click for a default size) · Shift = ${D.alt} · Alt = no snap · Esc returns to Select`,
      pointerDown(ev, ctx) {
        const p0 = gridPt(ctx.world, ctx.alt);
        beginGesture(pressGesture(ev, ctx, {
          cursor: 'crosshair',
          onDrag: () => shapeGesture(kind, p0),
          onClick: () => addShape(kind, p0.x, p0.y, D.w, D.h, false),
        }));
      },
      keyDown(ev) {
        if (ev.key === 'Escape') { setTool('select'); return true; }
        return false;
      },
    };
  }

  /* ================================================================================================================
   * Clipboard (internal + localStorage 'pid.clipboard' so copies survive project switches and tabs)
   * ============================================================================================================== */

  const CLIP_FORMAT = 'pid-clipboard';
  const ID_PREFIX = { component: 'c', pipe: 'p', text: 't', shape: 's', block: 'b' };

  /** Selected items plus pipes whose both ends are on selected items, in z-order. */
  function clipItems() {
    const ids = new Set(withFittings(selectedItems()).map(i => i.id));
    if (!ids.size) return [];
    const take = new Set(ids);
    for (const p of st.doc.pipes()) if (p.from && p.to && ids.has(p.from.item) && ids.has(p.to.item)) take.add(p.id);
    return st.doc.items.filter(it => take.has(it.id));
  }

  function copySelection(opts = {}) {
    const items = clipItems();
    if (!items.length) return null;
    const customSymbols = {};
    for (const it of items) {
      if (it.type !== 'component' || customSymbols[it.symbol]) continue;
      const def = defOf(it);
      if (def && def.custom && !def.missing) customSymbols[it.symbol] = PID.clone(PID.Symbols.get(it.symbol) || st.doc.data.customSymbols[it.symbol] || def);
    }
    const layers = Object.fromEntries(PID.LayerLib.rules(st.doc).list.map(l => [l.id, l.name])); // another project knows them by name only
    const clip = { format: CLIP_FORMAT, version: 1, stamp: Date.now(), items: PID.clone(items), customSymbols, layers, bounds: unionBounds(items) };
    if (opts.store !== false) {
      st.clipboard = clip;
      st.pasteCount = 0;
      try { localStorage.setItem(CLIP_KEY, JSON.stringify(clip)); } catch (e) { /* storage blocked or full: internal clipboard only */ }
    }
    return clip;
  }

  /** The newest clipboard: localStorage (another tab / an earlier session) or the internal one. */
  function readClipboard() {
    let ls = null;
    try { const raw = localStorage.getItem(CLIP_KEY); if (raw) ls = JSON.parse(raw); } catch (e) { ls = null; }
    if (ls && ls.format === CLIP_FORMAT && Array.isArray(ls.items) && ls.items.length && (!st.clipboard || +ls.stamp > +st.clipboard.stamp)) {
      st.clipboard = ls;
      st.pasteCount = 0;
    }
    return st.clipboard;
  }
  function hasClipboard() {
    if (st.clipboard && st.clipboard.items && st.clipboard.items.length) return true;
    try { return !!localStorage.getItem(CLIP_KEY); } catch (e) { return false; }
  }

  /** Clipboard items ready for doc.add: new ids, connections remapped inside the batch (other ends become free),
   *  translated by (dx, dy), fresh tags (auto-tag / new instrument loops; instruments of one loop share the new loop). */
  function prepareClipItems(src, dx, dy, layers = {}) {
    const list = PID.clone(src).filter(it => it && ID_PREFIX[it.type]);
    const ids = new Map();
    for (const it of list) ids.set(it.id, PID.uid(ID_PREFIX[it.type]));
    const loops = new Map();
    let loop = parseInt(st.doc.nextLoop(), 10) || (+settings().tagStart || 101);
    const counters = new Map();
    for (const it of list) {
      it.id = ids.get(it.id);
      it.locked = false;
      if (it.layer) {
        // another project: the layer with the same name; a hidden or locked layer takes no new items: the automatic one
        const LL = PID.LayerLib, r = LL.rules(st.doc), l = LL.find(r, it.layer) || r.list.find(x => x.name === layers[it.layer]);
        if (!LL.takesNew(l)) delete it.layer; else if (l.id) it.layer = l.id;
      }
      if (it.type === 'pipe') {
        it.points = (it.points || []).map(p => [clean(+p[0] + dx), clean(+p[1] + dy)]);
        for (const end of ['from', 'to']) {
          const e = it[end];
          it[end] = e && ids.has(e.item) ? { item: ids.get(e.item), port: e.port } : null;
        }
        continue;
      }
      it.x = clean((+it.x || 0) + dx);
      it.y = clean((+it.y || 0) + dy);
      if (it.type !== 'component') continue;
      const def = st.doc.symbolDef(it);
      if (def.instrument) {
        const old = String((it.props && it.props.loop) || '');
        if (!loops.has(old)) { while (PID.TagLib.blockedLoop(settings().tags, loop)) loop++; loops.set(old, String(loop++)); }
        it.props = Object.assign({}, it.props, { loop: loops.get(old) });
        it.tag = '';
      } else if (def.tagPrefix) {
        it.tag = ''; // doc.add assigns the next free tag
      } else {
        const m = /^(.+?)-(\d+)$/.exec(String(it.tag || ''));
        if (m) {
          if (!counters.has(m[1])) counters.set(m[1], parseInt(/(\d+)$/.exec(st.doc.nextTag(m[1]))[1], 10));
          let n = counters.get(m[1]);
          while (PID.TagLib.blocked(settings().tags, `${m[1]}-${n}`)) n++;
          counters.set(m[1], n + 1);
          it.tag = `${m[1]}-${n}`;
        }
      }
    }
    return list;
  }

  function registerClipSymbols(clip) {
    const defs = clip.customSymbols || {};
    for (const id in defs) {
      if (!PID.Symbols.has(id) && defs[id] && typeof defs[id] === 'object') {
        safe(() => PID.Symbols.registerCustom(Object.assign({}, defs[id], { id })));
      }
    }
  }

  /** Paste: at args.at (world), else centred on the pointer when it is over the canvas, else offset +20/+20 per
   *  repeated paste. args.clip / args.offset are used by duplicate. Returns the added items. */
  function paste(args = {}) {
    if (!st.doc) return [];
    const clip = args.clip || readClipboard();
    if (!clip || !Array.isArray(clip.items) || !clip.items.length) { toast('The clipboard is empty.'); return []; }
    flushNudge();
    closeEditor(true);
    registerClipSymbols(clip);
    let b = clip.bounds;
    if (!b) for (const it of clip.items) b = G.unionBox(b, PID.Model.itemBBox(it, st.doc, { label: false }));
    let dx = 0, dy = 0;
    const at = args.at || (args.offset === undefined && st.pointerInside && st.lastClient ? screenToWorld(st.lastClient.x, st.lastClient.y) : null);
    if (args.offset !== undefined) {
      dx = dy = +args.offset || 0;
    } else if (at && b) {
      dx = at.x - (b.x + b.w / 2);
      dy = at.y - (b.y + b.h / 2);
      if (snapOn()) { dx = G.snap(dx, gridSize()); dy = G.snap(dy, gridSize()); }
    } else {
      st.pasteCount = (st.pasteCount || 0) + 1;
      dx = dy = PASTE_OFFSET * st.pasteCount;
    }
    const added = st.doc.add(prepareClipItems(clip.items, dx, dy, clip.layers));
    if (!added.length) return [];
    st.doc.commit(args.label || `Paste ${labelFor(added)}`);
    if (st.toolName !== 'select') setTool('select');
    select(added.map(i => i.id));
    return added;
  }

  function cutSelection() {
    const clip = copySelection();
    if (!clip) return 0;
    return deleteSelection({ label: `Cut ${labelFor(selectedItems().filter(i => !PID.isLocked(i, st.doc)))}` });
  }
  function duplicateSelection() {
    const clip = copySelection({ store: false });
    if (!clip) return [];
    return paste({ clip, offset: gridSize() * 2, label: `Duplicate ${labelFor(clip.items)}` });
  }

  /* ================================================================================================================
   * Delete, arrange, lock, rotate / flip, align / distribute
   * ============================================================================================================== */

  function deleteSelection(opts = {}) {
    const sel = selectedItems();
    const del = sel.filter(i => !PID.isLocked(i, st.doc));
    const locked = sel.length - del.length;
    if (!del.length) {
      if (locked) toast(sel.some(i => i.locked) ? 'Locked items cannot be deleted — unlock them first (Ctrl+Shift+L).' : 'The layer of these items is locked — unlock it in View ▸ Layers.', 'warn');
      return 0;
    }
    flushNudge();
    closeEditor(false);
    const label = opts.label || `Delete ${labelFor(del)}`;
    const all = withFittings(del, true), ids = all.map(i => i.id);
    if (all.length > del.length) {       // the lines between the equipment and its header fittings go too
      const gone = new Set(ids);
      for (const p of st.doc.pipes()) if (!PID.isLocked(p, st.doc) && !gone.has(p.id) && p.from && p.to && gone.has(p.from.item) && gone.has(p.to.item)) ids.push(p.id);
    }
    const heal = pipesFn('beforeDelete');
    if (heal) safe(() => heal(ids.slice()));
    st.doc.remove(ids.filter(id => st.doc.has(id)));
    st.doc.commit(label);
    if (locked) toast(`${plural(locked, 'locked item')} kept.`, 'warn');
    return del.length;
  }

  const ARRANGE_LABEL = { front: 'Bring to front', back: 'Send to back', forward: 'Bring forward', backward: 'Send backward' };
  function arrange(mode) {
    const ids = st.selection.filter(id => st.doc.has(id));
    if (!ids.length || !st.doc.reorder(ids, mode)) return false;
    return st.doc.commit(ARRANGE_LABEL[mode] || 'Arrange');
  }

  function setLocked(flag) {
    const items = selectedItems().filter(i => !!i.locked !== flag);
    if (!items.length) return false;
    st.doc.updateMany(items.map(i => ({ id: i.id, patch: { locked: flag } })));
    redrawOverlay();
    return st.doc.commit(`${flag ? 'Lock' : 'Unlock'} ${labelFor(items)}`);
  }

  const transformable = it => !PID.isLocked(it, st.doc) && it.type !== 'block';
  const rotPt = (x, y, c, deg) => { const p = G.apply(G.rotate(deg, c.x, c.y), x, y); return { x: clean(p.x), y: clean(p.y) }; };

  /** Rotation / mirror centre: a single component turns in place; anything else about its (snapped) centre. */
  function transformPivot(items) {
    if (items.length === 1 && items[0].type === 'component') return { x: items[0].x, y: items[0].y };
    const b = unionBounds(items);
    return b ? gridPt(boxCentre(b)) : viewCentre();
  }

  function rotatePatch(it, c, deg) {
    switch (it.type) {
      case 'component':
      case 'text': {
        const p = rotPt(it.x, it.y, c, deg);
        return { x: p.x, y: p.y, rot: norm360((+it.rot || 0) + deg) };
      }
      case 'shape': {
        const a = rotPt(it.x, it.y, c, deg), b = rotPt(it.x + it.w, it.y + it.h, c, deg);
        if (it.shape === 'line') return { x: a.x, y: a.y, w: clean(b.x - a.x), h: clean(b.y - a.y) };
        return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: clean(Math.abs(b.x - a.x)), h: clean(Math.abs(b.y - a.y)) };
      }
      default: return null;
    }
  }

  function mirrorPatch(it, c, horizontal) {
    const mx = x => clean(2 * c.x - x), my = y => clean(2 * c.y - y);
    switch (it.type) {
      case 'component':
        return horizontal ? { x: mx(it.x), rot: norm360(-(+it.rot || 0)), flipX: !it.flipX } : { y: my(it.y), rot: norm360(-(+it.rot || 0)), flipY: !it.flipY };
      case 'text': {
        if (+it.rot) return horizontal ? { x: mx(it.x), rot: norm360(-it.rot) } : { y: my(it.y), rot: norm360(-it.rot) };
        // text stays readable: mirror its box, keep the anchor
        const tb = PID.Model.textBox(it);
        return horizontal ? { x: clean(2 * c.x - (tb.x + tb.width) + (it.x - tb.x)) } : { y: clean(2 * c.y - (tb.y + tb.height)) };
      }
      case 'shape': {
        if (it.shape === 'line') return horizontal ? { x: mx(it.x), w: clean(-it.w) } : { y: my(it.y), h: clean(-it.h) };
        const x0 = Math.min(it.x, it.x + it.w), y0 = Math.min(it.y, it.y + it.h);
        return horizontal ? { x: clean(2 * c.x - x0 - Math.abs(it.w)) } : { y: clean(2 * c.y - y0 - Math.abs(it.h)) };
      }
      default: return null;
    }
  }

  /** Apply a point transform to a whole plan (others via patchFn, rigid pipes point by point), let the other pipes
   *  follow, and commit. */
  function transformSelection(items, patchFn, ptFn, label) {
    flushNudge();
    closeEditor(true);
    const plan = planTransform(items);
    const patches = [];
    for (const it of plan.others) { const p = patchFn(it); if (p) patches.push({ id: it.id, patch: p }); }
    for (const p of plan.rigid) patches.push({ id: p.id, patch: { points: p.points.map(q => { const r = ptFn(q[0], q[1]); return [r.x, r.y]; }) } });
    if (patches.length) st.doc.updateMany(patches);
    detachStaticEnds(plan);
    follow(plan.comps, plan.rigidIds);
    redrawOverlay();
    return st.doc.commit(label);
  }

  function rotateSelection(deg) {
    const sel = selectedItems();
    const items = sel.filter(transformable);
    if (!items.length) {
      if (sel.some(i => PID.isLocked(i, st.doc))) toast('Locked items cannot be rotated.', 'warn');
      return false;
    }
    const c = transformPivot(items);
    return transformSelection(items, it => rotatePatch(it, c, deg), (x, y) => rotPt(x, y, c, deg), `Rotate ${labelFor(items)}`);
  }

  function flipSelection(axis) {
    const sel = selectedItems();
    const items = sel.filter(transformable);
    if (!items.length) {
      if (sel.some(i => PID.isLocked(i, st.doc))) toast('Locked items cannot be flipped.', 'warn');
      return false;
    }
    const H = axis === 'h';
    const c = transformPivot(items);
    return transformSelection(items, it => mirrorPatch(it, c, H),
      (x, y) => (H ? { x: clean(2 * c.x - x), y } : { x, y: clean(2 * c.y - y) }),
      `Flip ${labelFor(items)} ${H ? 'horizontally' : 'vertically'}`);
  }

  /** Translate items by individual deltas (align / distribute); connected pipes follow. */
  function applyMoves(moves, label) {
    const patches = [];
    for (const m of moves) {
      const dx = clean(m.dx), dy = clean(m.dy);
      if (!dx && !dy) continue;
      patches.push({ id: m.it.id, patch: { x: clean(m.it.x + dx), y: clean(m.it.y + dy) } });
    }
    if (!patches.length) return false;
    flushNudge();
    st.doc.updateMany(patches);
    follow(moves.filter(m => m.it.type === 'component').map(m => m.it.id));
    redrawOverlay();
    return st.doc.commit(label);
  }
  const alignables = () => movableSelection().filter(i => i.type !== 'pipe');
  const ALIGN_LABEL = { left: 'Align left', center: 'Align centres', right: 'Align right', top: 'Align top', middle: 'Align middles', bottom: 'Align bottom' };

  function alignSelection(mode) {
    const boxes = alignables().map(it => ({ it, b: itemBox(it) })).filter(e => e.b);
    if (boxes.length < 2) return false;
    const U = boxes.reduce((acc, e) => G.unionBox(acc, e.b), null);
    const moves = boxes.map(({ it, b }) => {
      let dx = 0, dy = 0;
      if (mode === 'left') dx = U.x - b.x;
      else if (mode === 'center') dx = U.x + U.w / 2 - (b.x + b.w / 2);
      else if (mode === 'right') dx = U.x + U.w - (b.x + b.w);
      else if (mode === 'top') dy = U.y - b.y;
      else if (mode === 'middle') dy = U.y + U.h / 2 - (b.y + b.h / 2);
      else if (mode === 'bottom') dy = U.y + U.h - (b.y + b.h);
      return { it, dx, dy };
    });
    return applyMoves(moves, ALIGN_LABEL[mode] || 'Align');
  }

  /** Spread centres evenly between the two outermost items. */
  function distribute(axis) {
    const H = axis === 'h';
    const e = alignables().map(it => { const b = itemBox(it); return b ? { it, c: H ? b.x + b.w / 2 : b.y + b.h / 2 } : null; })
      .filter(Boolean).sort((a, b) => a.c - b.c);
    if (e.length < 3) return false;
    const first = e[0].c, step = (e[e.length - 1].c - first) / (e.length - 1);
    // keep components on the grid (so their ports stay on it and connected lines stay orthogonal)
    const grid = +settings().gridSize || 10;
    const onGrid = (x, d) => (settings().snap !== false && x.it.type === 'component'
      ? PID.round((H ? x.it.x : x.it.y) + d, grid) - (H ? x.it.x : x.it.y) : d);
    return applyMoves(e.map((x, i) => { const d = onGrid(x, first + i * step - x.c); return { it: x.it, dx: H ? d : 0, dy: H ? 0 : d }; }),
      H ? 'Distribute horizontally' : 'Distribute vertically');
  }

  function setLineType(ids, type) {
    if (!PID.LineTypes[type]) return false;
    const defArrow = t => (PID.LineTypes.get(t).group === 'signal' ? 'none' : 'end');
    const patches = [];
    for (const id of ids) {
      const p = st.doc.get(id);
      if (!p || p.type !== 'pipe' || PID.isLocked(p, st.doc) || p.lineType === type) continue;
      const patch = { lineType: type };
      if ((p.arrow || 'none') === defArrow(p.lineType) && defArrow(type) !== p.arrow) patch.arrow = defArrow(type);
      patches.push({ id, patch });
    }
    if (!patches.length) return false;
    st.doc.updateMany(patches);
    return st.doc.commit(`Line type: ${PID.LineTypes[type].name}`);
  }

  /* ================================================================================================================
   * Renumber tags (by position: left to right, then top to bottom)
   * ============================================================================================================== */

  /** Patches that renumber the tags of `comps`. Equipment / valve tags 'PREFIX<n><suffix>' are renumbered per prefix
   *  (P-101A / P-101B stay a pair), instrument loops are renumbered as loops (FT-101 + FIC-101 keep sharing one).
   *  Whole drawing: numbers start at settings.tagStart. Selection: the selection's own numbers are reused. */
  function renumberPlan(comps, scoped) {
    const start = Math.max(0, Math.floor(+settings().tagStart || 101));
    const byPos = (a, b) => (a.x - b.x) || (a.y - b.y);
    const patches = [];
    // taken(n): numbers the tag registry reserves or retired are skipped
    const numbering = (sets, oldNums, taken) => {
      sets.sort((a, b) => byPos(a.pos, b.pos));
      const own = scoped ? Array.from(new Set(oldNums)).sort((a, b) => a - b) : [];
      const pool = own.filter(n => !taken(n));
      let next = own.length ? own[own.length - 1] + 1 : start;
      for (; pool.length < sets.length; next++) if (!taken(next)) pool.push(next);
      return pool;
    };
    // equipment, valves, ... grouped by prefix
    const groups = new Map();
    for (const c of comps) {
      if (defOf(c).instrument || !c.tag) continue;
      const m = /^(.*?\D)(\d+)([A-Za-z]*)$/.exec(String(c.tag).trim());
      if (!m) continue;
      if (!groups.has(m[1])) groups.set(m[1], []);
      groups.get(m[1]).push({ c, num: m[2], suffix: m[3] });
    }
    for (const [prefix, list] of groups) {
      // one set per number; exact duplicates (same number and suffix) become sets of their own
      const sets = [];
      const byNum = new Map();
      for (const e of list) {
        let s = byNum.get(e.num);
        if (!s || s.members.some(x => x.suffix === e.suffix)) { s = { num: e.num, members: [] }; sets.push(s); byNum.set(e.num, s); }
        s.members.push(e);
      }
      sets.forEach(s => { s.pos = s.members.map(x => x.c).sort(byPos)[0]; });
      const pad = Math.max(0, ...list.map(e => (e.num.length > 1 && e.num[0] === '0' ? e.num.length : 0)));
      const nums = numbering(sets, list.map(e => parseInt(e.num, 10)), n => !!PID.TagLib.blocked(settings().tags, prefix + n));
      sets.forEach((s, i) => {
        const n = String(nums[i]).padStart(pad, '0');
        for (const e of s.members) {
          const tag = `${prefix}${n}${e.suffix}`;
          if (tag !== e.c.tag) patches.push({ id: e.c.id, patch: { tag } });
        }
      });
    }
    // instrument loops
    const loopSets = new Map();
    for (const c of comps) {
      if (!defOf(c).instrument) continue;
      const loop = String((c.props && c.props.loop) || '').trim();
      if (!/^\d+$/.test(loop)) continue;
      if (!loopSets.has(loop)) loopSets.set(loop, { num: loop, members: [] });
      loopSets.get(loop).members.push(c);
    }
    const lsets = Array.from(loopSets.values());
    lsets.forEach(s => { s.pos = s.members.slice().sort(byPos)[0]; });
    const lnums = numbering(lsets, lsets.map(s => parseInt(s.num, 10)), n => PID.TagLib.blockedLoop(settings().tags, n));
    const lpad = Math.max(0, ...lsets.map(s => (s.num.length > 1 && s.num[0] === '0' ? s.num.length : 0)));
    lsets.forEach((s, i) => {
      const n = String(lnums[i]).padStart(lpad, '0');
      for (const c of s.members) if (String(c.props.loop) !== n) patches.push({ id: c.id, patch: { props: { loop: n } } });
    });
    return { patches, start };
  }

  async function renumberTags() {
    const d = st.doc;
    const selComps = selectedItems().filter(i => i.type === 'component');
    const scoped = selComps.length > 0;
    const { patches, start } = renumberPlan(scoped ? selComps : d.components(), scoped);
    if (!patches.length) { toast('The tags are already numbered in order.', 'info'); return false; }
    const ok = await UI.confirm(
      `Renumber ${plural(patches.length, 'tag')} ${scoped ? 'of the selected items' : 'in this drawing'} by position — left to right, then top to bottom${scoped ? ', reusing their current numbers' : `, starting at ${start}`}? Instrument loops are renumbered as loops.`,
      { title: 'Renumber tags', okLabel: 'Renumber' });
    if (!ok) return false;
    const live = patches.filter(p => d.has(p.id));
    if (!live.length) return false;
    d.updateMany(live);
    const done = d.commit('Renumber tags');
    if (done) toast(`${plural(live.length, 'tag')} renumbered.`, 'success');
    return done;
  }

  /* ================================================================================================================
   * Find (Ctrl+F): floating bar over the canvas; Enter = next match (select + zoom), Shift+Enter = previous
   * ============================================================================================================== */

  function findMatches(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q || !st.doc) return [];
    const hits = [];
    for (const it of st.doc.items) {
      if (isHidden(it)) continue;
      const tag = String(it.tag || '').toLowerCase();
      const hay = [it.tag, it.desc, it.text, it.lineNo, it.label, it.title, it.type === 'component' ? defOf(it).name : '']
        .filter(Boolean).join('\n').toLowerCase();
      if (!hay.includes(q)) continue;
      hits.push({ id: it.id, rank: tag === q ? 0 : tag.startsWith(q) ? 1 : 2, b: itemBox(it) || { x: 0, y: 0 } });
    }
    hits.sort((a, b) => a.rank - b.rank || (a.b.y - b.b.y) || (a.b.x - b.b.x));
    return hits.map(h => h.id);
  }

  function openFind() {
    if (!st.inited) return;
    if (st.find) { st.find.input.focus(); st.find.input.select(); return; }
    const input = UI.el('input', { class: 'input input-sm', type: 'text', placeholder: 'Find tag, line no. or text', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Find in drawing' });
    const count = UI.el('span', { class: 'pid-find-count', 'aria-live': 'polite' });
    const btn = (icon, label, fn) => UI.el('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, html: UI.icon(icon, 14), onClick: fn });
    const bar = UI.el('div', { class: 'pid-findbar', role: 'search' },
      UI.el('span', { class: 'pid-find-icon', html: UI.icon('search', 14), 'aria-hidden': 'true' }), input, count,
      btn('chevron-up', 'Previous match (Shift+Enter)', () => stepFind(-1)),
      btn('chevron-down', 'Next match (Enter)', () => stepFind(1)),
      btn('x', 'Close (Esc)', () => closeFind()));
    bar.addEventListener('pointerdown', ev => ev.stopPropagation());
    bar.addEventListener('keydown', ev => {
      if (ev.isComposing) return;
      if (ev.key === 'Escape') { ev.preventDefault(); closeFind(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); stepFind(ev.shiftKey ? -1 : 1); }
      else if ((ev.ctrlKey || ev.metaKey) && isKey(ev, 'f')) { ev.preventDefault(); input.select(); }
      ev.stopPropagation();
    });
    input.addEventListener('input', () => updateFind());
    st.html.appendChild(bar);
    st.find = { bar, input, count, matches: [], index: -1 };
    if (st.lastFind) { input.value = st.lastFind; updateFind(); }
    input.focus();
    input.select();
  }
  function updateFind() {
    const F = st.find;
    if (!F) return;
    const q = F.input.value;
    const prev = F.matches[F.index];
    F.matches = findMatches(q);
    F.index = prev ? F.matches.indexOf(prev) : -1;
    const n = F.matches.length;
    F.bar.classList.toggle('no-match', !!q.trim() && !n);
    F.count.textContent = !q.trim() ? '' : !n ? 'No matches' : F.index >= 0 ? `${F.index + 1} of ${n}` : plural(n, 'match', 'matches');
    drawFindMarks();
  }
  function stepFind(dir) {
    const F = st.find;
    if (!F) return;
    if (!F.matches.length) updateFind();
    const n = F.matches.length;
    if (!n) return;
    F.index = F.index < 0 ? (dir > 0 ? 0 : n - 1) : (F.index + dir + n) % n;
    const id = F.matches[F.index];
    select([id]);
    zoomToItems([id]);
    F.count.textContent = `${F.index + 1} of ${n}`;
    drawFindMarks();
  }
  function closeFind() {
    const F = st.find;
    if (!F) return false;
    st.lastFind = F.input.value;
    st.find = null;
    F.bar.remove();
    clearLayer(ov('find'));
    focusCanvas();
    return true;
  }
  function drawFindMarks() {
    const g = ov('find');
    clearLayer(g);
    const F = st.find;
    if (!F || !st.doc) return;
    F.matches.forEach((id, i) => {
      const it = st.doc.get(id);
      const b = it && G.expandBox(itemBox(it, { label: true }), px(5));
      if (!b) return;
      g.appendChild(S('rect', {
        class: `find-mark${i === F.index ? ' current' : ''}`, x: b.x, y: b.y, width: b.w, height: b.h, rx: px(3),
        'stroke-width': px(i === F.index ? 2 : 1.5),
      }));
    });
  }

  /** Fit the view to some items (find, history "show", export "reveal"). */
  function zoomToItems(ids) {
    const items = (Array.isArray(ids) ? ids : [ids]).map(id => st.doc.get(id)).filter(Boolean);
    const box = unionBounds(items, { label: true });
    if (!box) return;
    fitBox(G.expandBox(box, 20), { margin: 60, maxZoom: Math.max(2, Math.min(st.view.zoom, ZOOM_MAX)) });
  }

  /* ================================================================================================================
   * Insert commands, selection commands, view toggles
   * ============================================================================================================== */

  function insertText(at) {
    const p = gridPt(at || viewCentre());
    const it = st.doc.addNew(PID.Model.text(p.x, p.y, 'TEXT'));
    st.doc.commit('Insert text');
    if (st.toolName !== 'select') setTool('select');
    select([it.id]);
    editText(it.id, { selectAll: true });
    return it;
  }
  /** Nearest grid position to the block's current one where it overlaps no item and no sheet furniture (title block,
   *  revision table, legend, equipment header) and stays inside the frame; null when the block fits nowhere. */
  function freeSpotFor(it) {
    const d = st.doc, G = PID.Geom;
    const box = safe(() => PID.Model.itemBBox(it, d), null);
    if (!box || !(box.w > 0) || !(box.h > 0)) return null;
    const dx = box.x - it.x, dy = box.y - it.y; // block origin -> drawn box
    const others = [];
    d.items.forEach(o => { if (o.id !== it.id) { const b = safe(() => PID.Model.itemBBox(o, d), null); if (b) others.push(G.expandBox(b, 10)); } });
    const lay = PID.Sheet && PID.Sheet.layout ? safe(() => PID.Sheet.layout(d), null) : null;
    if (lay) ['titleBlock', 'revisions', 'legend', 'header'].forEach(k => { if (lay[k] && lay[k].w) others.push(G.expandBox(lay[k], 10)); });
    const fr = (lay && lay.frame) || (PID.Sheet && PID.Sheet.frame ? safe(() => PID.Sheet.frame(d), null) : null);
    const free = (x, y) => {
      const b = { x: x + dx, y: y + dy, w: box.w, h: box.h };
      if (fr && (b.x < fr.x + 10 || b.y < fr.y + 10 || b.x + b.w > fr.x + fr.w - 10 || b.y + b.h > fr.y + fr.h - 10)) return false;
      return !others.some(o => G.boxesIntersect(o, b));
    };
    if (free(it.x, it.y)) return null;
    if (!fr) return null;
    const step = 20, cands = [];
    for (let y = fr.y; y <= fr.y + fr.h; y += step) for (let x = fr.x; x <= fr.x + fr.w; x += step) cands.push([x, y, (x - it.x) ** 2 + (y - it.y) ** 2]);
    cands.sort((a, b) => a[2] - b[2]);
    const hit = cands.find(c => free(c[0], c[1]));
    return hit ? gridPt({ x: hit[0], y: hit[1] }) : null;
  }

  function insertBlock(kind, at) {
    const c = at || viewCentre();
    const w = +PID.Model.block(kind, 0, 0).w || 300;
    const p = gridPt({ x: c.x - w / 2, y: c.y - 40 });
    const it = st.doc.addNew(PID.Model.block(kind, p.x, p.y));
    if (!at) {
      // menu / toolbar insert: do not drop the block on top of the drawing
      const spot = freeSpotFor(it);
      if (spot) { st.doc.update(it.id, { x: spot.x, y: spot.y }); safe(() => revealBox(PID.Model.itemBBox(st.doc.get(it.id), st.doc))); }
    }
    st.doc.commit(kind === 'equipmentTable' ? 'Insert equipment table' : 'Insert note');
    if (st.toolName !== 'select') setTool('select');
    select([it.id]);
    return it;
  }

  function selectAll() {
    if (st.toolName !== 'select') setTool('select');
    select(st.doc.items.map(i => i.id));
  }
  function deselect() {
    if (st.find) closeFind();
    if (st.toolName !== 'select') { setTool('select'); return; }
    clearSelection();
  }

  function toggleSetting(key, onLabel, offLabel) {
    const on = settings()[key] === false;
    st.doc.setSettings({ [key]: on });
    st.doc.commit(on ? onLabel : offLabel);
    scheduleGrid();
    return on;
  }
  function toggleJumps() {
    const cur = settings().lineJumps || 'arc';
    if (cur !== 'none') st.lastJumpMode = cur;
    const next = cur === 'none' ? (st.lastJumpMode && st.lastJumpMode !== 'none' ? st.lastJumpMode : 'arc') : 'none';
    st.doc.setSettings({ lineJumps: next });
    st.doc.commit(next === 'none' ? 'Line jumps off' : 'Line jumps on');
  }

  /* ================================================================================================================
   * Context menu
   * ============================================================================================================== */

  function itemMenu(world) {
    const sel = selectedItems();
    const one = sel.length === 1 ? sel[0] : null;
    const pipes = sel.filter(i => i.type === 'pipe');
    const m = [
      { command: 'edit.cut' },
      { command: 'edit.copy' },
      { label: 'Paste', icon: 'paste', shortcut: 'Ctrl+V', disabled: !hasClipboard(), onClick: () => paste({ at: world }) },
      { command: 'edit.duplicate' },
      { command: 'edit.delete' },
      '-',
    ];
    if (one) m.push({ command: 'edit.editLabel', label: one.type === 'component' ? 'Edit tag' : one.type === 'pipe' ? 'Edit line number' : one.type === 'text' ? 'Edit text' : one.type === 'shape' ? 'Edit label' : 'Edit…' });
    if (one && PID.Sheets && PID.Sheets.contextItems) { const extra = safe(() => PID.Sheets.contextItems(one), []) || []; if (extra.length) m.push(...extra, '-'); } // js/sheets.js: sheet links
    if (one && PID.ProcUI && PID.ProcUI.contextItems) { const extra = safe(() => PID.ProcUI.contextItems(one), []) || []; if (extra.length) m.push(...extra, '-'); } // js/procdata-ui.js: process calcs
    if (one && PID.Explain && PID.Explain.contextItems) { const extra = safe(() => PID.Explain.contextItems(one), []) || []; if (extra.length) m.push(...extra, '-'); } // js/ai/explain.js: explain this item
    m.push({ command: 'edit.rotateCW' }, { command: 'edit.rotateCCW' }, { command: 'edit.flipH' }, { command: 'edit.flipV' }, '-');
    m.push({ label: 'Arrange', icon: 'layers', children: [{ command: 'edit.bringFront' }, { command: 'edit.bringForward' }, { command: 'edit.sendBackward' }, { command: 'edit.sendBack' }] });
    if (sel.length >= 2) {
      m.push({
        label: 'Align', icon: 'align-left', children: [
          { command: 'edit.alignLeft' }, { command: 'edit.alignCenter' }, { command: 'edit.alignRight' }, '-',
          { command: 'edit.alignTop' }, { command: 'edit.alignMiddle' }, { command: 'edit.alignBottom' }, '-',
          { command: 'edit.distributeH' }, { command: 'edit.distributeV' },
        ],
      });
    }
    if (sel.some(i => !i.locked)) m.push({ command: 'edit.lock' });
    if (sel.some(i => i.locked)) m.push({ command: 'edit.unlock' });
    if (pipes.length) {
      m.push('-');
      if (one && one.type === 'pipe') {
        const args = { id: one.id, ids: [one.id] };
        m.push({ command: 'pipe.reverse', label: 'Reverse direction', icon: 'refresh', args },
          { command: 'pipe.reroute', label: 'Re-route', icon: 'git-branch', args },
          { command: 'pipe.straighten', label: 'Straighten', icon: 'line', args });
      }
      m.push({
        label: 'Line type', icon: 'pipe', children: PID.LineTypes.order.map(k => ({
          label: PID.LineTypes[k].name, checked: pipes.every(p => p.lineType === k), disabled: pipes.every(p => PID.isLocked(p, st.doc)),
          onClick: () => setLineType(pipes.map(p => p.id), k),
        })),
      });
    }
    if (one && one.type === 'component' && defOf(one).custom) {
      m.push('-', {
        label: 'Edit symbol in Designer…', icon: 'pen-tool', disabled: !C.isEnabled('tools.editSymbol'),
        onClick: () => C.run('tools.editSymbol', { symbolId: one.symbol }),
      });
    }
    m.push('-', { label: 'Properties', icon: 'sliders', onClick: () => bus.emit('panel:show', 'props') });
    return m;
  }

  function canvasMenu(world) {
    return [
      { label: 'Paste here', icon: 'paste', shortcut: 'Ctrl+V', disabled: !hasClipboard(), onClick: () => paste({ at: world }) },
      { command: 'edit.selectAll' },
      { label: 'Insert text here', icon: 'text', onClick: () => insertText(world) },
      '-',
      { command: 'view.zoomFit' },
      ...(C.get('ai.explainDrawing') ? [{ command: 'ai.explainDrawing', label: 'Explain this drawing', icon: 'explain' }] : []),  // js/ai/explain.js
      '-',
      { label: 'Sheet properties', icon: 'settings', onClick: () => { clearSelection(); bus.emit('panel:show', 'props'); } },
    ];
  }

  function onContextMenu(ev) {
    ev.preventDefault();
    if (!st.inited || !st.doc) return;
    closeEditor(true);
    flushNudge();
    if (st.gesture) cancelGesture();
    st.lastClient = { x: ev.clientX, y: ev.clientY };
    const ctx = makeCtx(ev, { hit: true });
    const tool = st.tool;
    if (tool && typeof tool.contextMenu === 'function' && safe(() => tool.contextMenu(ev, ctx), false)) return;
    if (st.toolName === 'place') { setTool('select'); return; } // right-click cancels placing
    const t = ctx.target;
    const id = t && t.item && /^(item|label|port|handle)$/.test(t.kind) ? t.item.id : null;
    if (id && !isSelected(id)) select([id]);
    UI.contextMenu(ev.clientX, ev.clientY, id ? itemMenu(ctx.world) : canvasMenu(ctx.world));
  }

  /* ================================================================================================================
   * Commands (ARCHITECTURE.md §2.5 [editor])
   * ============================================================================================================== */

  function registerCommands() {
    const reg = (name, def) => C.register(name, Object.assign({ group: name.split('.')[0] }, def));
    const ready = () => st.inited && !!st.doc;
    const hasSel = () => ready() && st.selection.length > 0;
    const unlockedSel = () => ready() && selectedItems().some(i => !PID.isLocked(i, st.doc));
    const rotatable = () => ready() && selectedItems().some(transformable);
    const nAlign = n => () => ready() && alignables().length >= n;

    // edit
    reg('edit.cut', { label: 'Cut', icon: 'cut', shortcut: 'Ctrl+X', enabled: unlockedSel, run: () => cutSelection() });
    reg('edit.copy', { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', enabled: hasSel, run: () => copySelection() });
    reg('edit.paste', { label: 'Paste', icon: 'paste', shortcut: 'Ctrl+V', enabled: () => ready() && hasClipboard(), run: a => paste(a && typeof a === 'object' ? a : {}) });
    reg('edit.duplicate', { label: 'Duplicate', icon: 'duplicate', shortcut: 'Ctrl+D', enabled: hasSel, run: () => duplicateSelection() });
    reg('edit.delete', { label: 'Delete', icon: 'trash', shortcut: ['Delete', 'Backspace'], enabled: unlockedSel, run: () => deleteSelection() });
    reg('edit.selectAll', { label: 'Select all', icon: 'select', shortcut: 'Ctrl+A', enabled: () => ready() && st.doc.items.length > 0, run: () => selectAll() });
    reg('edit.deselect', { label: 'Deselect', icon: 'x', shortcut: 'Escape', enabled: ready, run: () => deselect() });
    reg('edit.editLabel', { label: 'Edit tag / text', icon: 'edit', shortcut: 'F2', enabled: () => ready() && st.selection.length === 1, run: () => editSelectionLabel() });
    reg('edit.rotateCW', { label: 'Rotate clockwise', icon: 'rotate-cw', shortcut: 'R', enabled: rotatable, run: () => rotateSelection(90) });
    reg('edit.rotateCCW', { label: 'Rotate counter-clockwise', icon: 'rotate-ccw', shortcut: 'Shift+R', enabled: rotatable, run: () => rotateSelection(-90) });
    reg('edit.flipH', { label: 'Flip horizontal', icon: 'flip-h', shortcut: 'X', enabled: rotatable, run: () => flipSelection('h') });
    reg('edit.flipV', { label: 'Flip vertical', icon: 'flip-v', shortcut: 'Y', enabled: rotatable, run: () => flipSelection('v') });
    // front/back are registered before forward/backward so an exact Shift match wins on every keyboard layout;
    // Shift+] reports '}' on US layouts, hence the second binding
    reg('edit.bringFront', { label: 'Bring to front', icon: 'layers', shortcut: ['Ctrl+Shift+]', 'Ctrl+Shift+}'], enabled: hasSel, run: () => arrange('front') });
    reg('edit.sendBack', { label: 'Send to back', shortcut: ['Ctrl+Shift+[', 'Ctrl+Shift+{'], enabled: hasSel, run: () => arrange('back') });
    reg('edit.bringForward', { label: 'Bring forward', shortcut: 'Ctrl+]', enabled: hasSel, run: () => arrange('forward') });
    reg('edit.sendBackward', { label: 'Send backward', shortcut: 'Ctrl+[', enabled: hasSel, run: () => arrange('backward') });
    [['edit.alignLeft', 'left', 'align-left'], ['edit.alignCenter', 'center', 'align-center'], ['edit.alignRight', 'right', 'align-right'],
      ['edit.alignTop', 'top', 'align-top'], ['edit.alignMiddle', 'middle', 'align-middle'], ['edit.alignBottom', 'bottom', 'align-bottom']]
      .forEach(([name, mode, icon]) => reg(name, { label: ALIGN_LABEL[mode], icon, enabled: nAlign(2), run: () => alignSelection(mode) }));
    reg('edit.distributeH', { label: 'Distribute horizontally', icon: 'distribute-h', enabled: nAlign(3), run: () => distribute('h') });
    reg('edit.distributeV', { label: 'Distribute vertically', icon: 'distribute-v', enabled: nAlign(3), run: () => distribute('v') });
    reg('edit.lock', { label: 'Lock', icon: 'lock', shortcut: 'Ctrl+L', enabled: () => ready() && selectedItems().some(i => !i.locked), run: () => setLocked(true) });
    reg('edit.unlock', { label: 'Unlock', icon: 'unlock', shortcut: 'Ctrl+Shift+L', enabled: () => ready() && selectedItems().some(i => i.locked), run: () => setLocked(false) });
    reg('edit.renumber', { label: 'Renumber tags…', icon: 'tag', enabled: () => ready() && st.doc.components().some(c => c.tag), run: () => renumberTags() });
    reg('edit.find', { label: 'Find…', icon: 'search', shortcut: 'Ctrl+F', enabled: ready, run: () => openFind() });

    // tools
    const tool = (name, label, icon, shortcut, extra) => reg(`tool.${name}`, Object.assign({
      label, icon, shortcut, enabled: ready, checked: () => st.toolName === name, run: () => setTool(name),
    }, extra || {}));
    tool('select', 'Select', 'select', 'V');
    tool('pan', 'Pan', 'pan', 'H');
    tool('pipe', 'Pipe / signal line', 'pipe', 'L', {
      enabled: () => ready() && st.tools.has('pipe'),
      run: a => setTool('pipe', Object.assign({ lineType: currentLineType() }, a && typeof a === 'object' ? a : {})),
    });
    tool('text', 'Text', 'text', 'T');
    tool('rect', 'Rectangle', 'rect', 'B');
    tool('ellipse', 'Ellipse', 'ellipse', 'E');
    tool('line', 'Line', 'line', 'Shift+L');

    // view
    reg('view.zoomIn', { label: 'Zoom in', icon: 'zoom-in', shortcut: ['+', '='], enabled: ready, run: () => zoomBy(ZOOM_STEP) });
    reg('view.zoomOut', { label: 'Zoom out', icon: 'zoom-out', shortcut: '-', enabled: ready, run: () => zoomBy(1 / ZOOM_STEP) });
    reg('view.zoomFit', { label: 'Zoom to fit', icon: 'fit', shortcut: ['0', 'Shift+1'], enabled: ready, run: () => zoomFit() });
    reg('view.zoom100', { label: 'Zoom 100 %', shortcut: '1', enabled: ready, run: () => zoom100() });
    reg('view.zoomSelection', { label: 'Zoom to selection', icon: 'maximize', shortcut: 'Shift+2', enabled: hasSel, run: () => zoomSelection() });
    reg('view.toggleGrid', {
      label: 'Grid', icon: 'grid', shortcut: 'G', enabled: ready, checked: () => ready() && settings().showGrid !== false,
      run: () => toggleSetting('showGrid', 'Show grid', 'Hide grid'),
    });
    reg('view.toggleSnap', {
      label: 'Snap to grid', icon: 'magnet', shortcut: 'Shift+G', enabled: ready, checked: () => ready() && settings().snap !== false,
      run: () => toggleSetting('snap', 'Snap to grid on', 'Snap to grid off'),
    });
    reg('view.toggleJumps', {
      label: 'Line jumps', enabled: ready, checked: () => ready() && (settings().lineJumps || 'arc') !== 'none', run: () => toggleJumps(),
    });

    // insert
    reg('insert.text', { label: 'Text', icon: 'text', enabled: ready, run: a => insertText(a && a.at) });
    reg('insert.note', { label: 'Note', icon: 'note', enabled: ready, run: a => insertBlock('note', a && a.at) });
    reg('insert.equipmentTable', { label: 'Equipment table', icon: 'table', enabled: ready, run: a => insertBlock('equipmentTable', a && a.at) });
  }

  /* ================================================================================================================
   * Document & bus listeners
   * ============================================================================================================== */

  const sheetDims = () => (st.doc ? `${st.doc.sheet.width}x${st.doc.sheet.height}` : '');

  function onDocChange(e) {
    if (!e) return;
    switch (e.kind) {
      case 'reset': {
        // the whole document was replaced (open, undo / redo, restore, import): drop any edit in progress without
        // writing old geometry into the new document
        if (st.gesture) { st.gesture = null; endGesture(); }
        clearTimeout(st.nudge.timer);
        st.nudge.timer = null;
        dropEditor();
        st.hoverId = null;
        const fresh = e.reason === 'open' || e.reason === 'import' || e.reason === 'new';
        if (fresh) setSelection([]); else pruneSelection();
        reapplyClasses();
        drawFallbackPaper();
        st.sheetDims = sheetDims();
        if (fresh) { st.needFit = true; zoomFit(); } else scheduleGrid();
        if (st.toolName === 'place' && place.def) { place.tag = previewTag(place.def); refreshPlaceGhost(); }
        if (st.find) updateFind();
        break;
      }
      case 'remove':
        if (st.editor && st.editor.id && !st.doc.has(st.editor.id)) dropEditor();
        pruneSelection();
        if (st.find) updateFind();
        break;
      case 'sheet': {
        drawFallbackPaper();
        scheduleGrid();
        const dims = sheetDims();
        if (dims !== st.sheetDims) { st.sheetDims = dims; zoomFit(); } // a new paper size: show all of it
        break;
      }
      case 'update':
        pruneSelection(); // put on a hidden layer
        if (st.find) updateFind();
        break;
      case 'settings':
        pruneSelection();
        scheduleGrid();
        if (st.find && (!e.keys || e.keys.indexOf('layers') >= 0)) updateFind();
        break;
      default:
        break;
    }
    scheduleOverlay();
  }

  function onLibraryChange(e) {
    pruneSelection(); // a symbol of another category may be on a hidden layer now
    if (st.toolName !== 'place' || !place.symbol || (e && e.id && e.id !== place.symbol)) return;
    if (e && e.action === 'remove' && !PID.Symbols.get(place.symbol)) { setTool('select'); return; }
    place.def = st.doc.symbolDef(place.symbol);
    ghost.key = '';
    refreshPlaceGhost();
  }

  function bindEvents() {
    const svg = st.svg, wrap = st.wrap;
    svg.addEventListener('pointerdown', onPointerDown);
    svg.addEventListener('pointermove', onPointerMove);
    svg.addEventListener('pointerup', onPointerUp);
    svg.addEventListener('pointercancel', onPointerCancel);
    svg.addEventListener('pointerleave', onPointerLeave);
    svg.addEventListener('pointerenter', () => { st.pointerInside = true; });
    svg.addEventListener('wheel', onWheel, { passive: false });
    svg.addEventListener('dblclick', onDblClick);
    svg.addEventListener('contextmenu', onContextMenu);
    svg.addEventListener('dragstart', ev => ev.preventDefault()); // no native dragging of SVG text / images
    wrap.addEventListener('dragenter', onDragOver);
    wrap.addEventListener('dragover', onDragOver);
    wrap.addEventListener('dragleave', onDragLeave);
    wrap.addEventListener('drop', onDrop);
    document.addEventListener('dragstart', onDocDragStart);
    document.addEventListener('dragend', onDocDragEnd);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    st.offs.push(st.doc.on('change', onDocChange));
    st.offs.push(bus.on('render:all', e => { if (e && e.layer === st.layers.items) { reapplyClasses(); scheduleOverlay(); } }));
    st.offs.push(bus.on('library:change', onLibraryChange));
    st.offs.push(bus.on('linetype:change', t => {
      const type = typeof t === 'string' ? t : (t && (t.type || t.lineType));
      if (PID.LineTypes[type] && PID.LineTypes.get(type).group === 'signal' && type !== 'mechanical') st.lastSignalType = type;
    }));
    if (typeof ResizeObserver === 'function') {
      st.ro = new ResizeObserver(() => onResize());
      st.ro.observe(wrap);
    } else {
      window.addEventListener('resize', onResize);
    }
  }

  /* ================================================================================================================
   * Init & public API
   * ============================================================================================================== */

  function init() {
    if (st.inited) return Editor;
    if (!PID.app.doc) PID.app.doc = new PID.Doc();
    st.doc = PID.app.doc;
    st.lastJumpMode = st.doc.settings.lineJumps && st.doc.settings.lineJumps !== 'none' ? st.doc.settings.lineJumps : 'arc';
    buildCanvas();
    attachRenderers();
    registerTool('select', SelectTool);
    registerTool('pan', PanTool);
    registerTool('place', PlaceTool);
    registerTool('text', TextTool);
    Object.keys(SHAPES).forEach(k => registerTool(k, shapeTool(k)));
    registerCommands();
    bindEvents();
    st.inited = true;
    st.sheetDims = sheetDims();
    setTool('select');
    measure();
    if (st.size.w && st.size.h) zoomFit(); else st.needFit = true;
    scheduleGrid();
    return Editor;
  }

  const Editor = {
    init,
    get doc() { return st.doc; },
    /** Live view state {x, y, zoom}: local px = world * zoom + (x, y). Change it through zoomTo / panBy. */
    get view() { return st.view; },
    get svg() { return st.svg; },
    get layers() { return st.layers; },
    get tool() { return st.toolName; },
    get toolOpts() { return st.toolOpts; },
    get selection() { return st.selection.slice(); },
    get dragging() { return !!st.gesture; },
    get editing() { return !!st.editor; },

    // view
    zoomTo, zoomBy, zoomFit, zoom100, zoomSelection, zoomToItems, panBy, revealBox, fitBox,
    screenToWorld, worldToScreen, visibleBounds, viewCentre,

    // tools
    registerTool, setTool, getTool, startPlacing, dropSymbol,

    // selection
    holdMs: HOLD_MS, // press-and-hold time of the Hand; Infinity = off (the browser tests: a slow test computer holds the button too)
    select, clearSelection, selectedItems, isSelected, selectAll,

    // overlay / helpers for tools (pipes.js)
    overlayLayer, px, snap, hitTest, setStatus, setCursor, redrawOverlay, drawPorts, makeCtx,
    beginDrag: beginGesture, cancelDrag: cancelGesture,
    follow: (ids, exclude) => follow(ids, exclude),

    // keyboard (app.js calls this before PID.Commands.match)
    handleKey,

    // actions (also reachable through PID.Commands)
    copy: copySelection, cut: cutSelection, paste, duplicate: duplicateSelection, deleteSelection,
    rotate: rotateSelection, flip: flipSelection, align: alignSelection, distribute, arrange, setLocked, setLineType,
    renumberTags, openFind, closeFind, insertText, insertBlock,
    editItem: id => editTarget({ kind: 'item', id, item: st.doc && st.doc.get(id) }, { world: viewCentre() }),
    closeEditor, focus: focusCanvas,
  };

  PID.Editor = Editor;
})(window.PID);
