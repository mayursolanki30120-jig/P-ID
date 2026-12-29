/* P&ID Designer — exchange-underlay.js
 * PID.Underlay: an existing drawing (SVG, PNG, JPG, WebP) shown under the sheet as a locked, semi-transparent trace
 * layer, so old P&IDs can be redrawn on top of it.
 *
 *   - lives in its own editor layer  g#layer-underlay  (above the paper, below grid and items, pointer-events none);
 *     it is never part of the drawing: SVG / PNG / PDF / DXF / DEXPI exports and prints leave it out
 *   - one underlay per sheet (multi-sheet projects: per sheet id), stored per project in Store meta 'underlay:<projectId>'
 *     = {v:1, sheets: {<sheetKey>: rec}}; rec = {name, kind, mime, href (data URL), iw, ih, cx, cy, w, h, rot, opacity,
 *     visible, tint:'none'|'grey'|'blue', addedAt}. Not in the doc JSON, so undo snapshots stay small.
 *   - "Move / scale" editor tool 'underlay': drag to move, corner handles scale (aspect kept), arrows nudge,
 *     Enter / Esc / click outside = done. Panel: opacity, colour (original / grey / blue ink), fit to sheet / frame,
 *     rotate 90°, scale %, replace, remove.
 * Commands: underlay.import, underlay.toggle (Alt+Shift+U), underlay.adjust, underlay.panel, underlay.remove.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const bus = PID.bus;
  const META = id => `underlay:${id}`;
  const MAX_BYTES = 40 * 1024 * 1024;
  const TINTS = [['none', 'Original', 'Colours of the file'], ['grey', 'Grey', 'Greyscale'], ['blue', 'Blue ink', 'Dark lines turn blue — easy to tell from your own drawing']];
  const COMMAND_NAMES = ['underlay.import', 'underlay.toggle', 'underlay.adjust', 'underlay.panel', 'underlay.remove'];

  const st = {
    projectId: null,
    data: { v: 1, sheets: {} },
    adjusting: false,
    drag: null,
    chip: null,
    panel: null,
    loadSeq: 0,
  };

  const E = () => PID.Editor;
  const doc = () => (PID.app && PID.app.doc) || null;
  const projectId = () => { const p = PID.Projects && PID.Projects.current ? PID.Projects.current() : null; return (p && p.id) || null; };
  const sheetsOf = () => { const d = doc(); return (d && d.data && d.data.sheets) || null; };
  const sheetKey = () => { const s = sheetsOf(); return (s && s.active) || 'main'; };
  function rec() {
    const all = st.data.sheets;
    const k = sheetKey();
    if (all[k]) return all[k];
    const s = sheetsOf();
    const first = s && Array.isArray(s.list) && s.list[0] && s.list[0].id;
    if (k !== 'main' && all.main && first === k) {
      // a one-sheet project became a multi-sheet project: its underlay belongs to the first sheet
      all[k] = all.main;
      delete all.main;
      save();
      return all[k];
    }
    if (k === 'main') {
      // back to one sheet: keep the underlay of the sheet that is left
      const keys = Object.keys(all);
      if (keys.length === 1) { all.main = all[keys[0]]; delete all[keys[0]]; save(); return all.main; }
    }
    return null;
  }
  const toast = (m, type = 'info', o = {}) => UI.toast(m, Object.assign({ type }, o));
  const r2 = v => Math.round(v * 100) / 100;

  /* ================================================================================================================
   * Persistence
   * ============================================================================================================== */

  async function load() {
    const id = projectId();
    const seq = ++st.loadSeq;
    st.projectId = id;
    let data = null;
    if (id && PID.Store && PID.Store.getMeta) { try { data = await PID.Store.getMeta(META(id)); } catch (e) { data = null; } }
    if (seq !== st.loadSeq) return;
    st.data = normalize(data);
    if (st.adjusting && !rec()) stopAdjust();
    render();
  }
  function normalize(data) {
    const out = { v: 1, sheets: {} };
    if (!data || typeof data !== 'object' || !data.sheets) return out;
    for (const k of Object.keys(data.sheets)) {
      const r = data.sheets[k];
      if (!r || typeof r.href !== 'string' || !/^data:image\//.test(r.href)) continue;
      out.sheets[k] = Object.assign({ name: 'underlay', kind: 'raster', iw: 1, ih: 1, cx: 0, cy: 0, w: 100, h: 100, rot: 0, opacity: 0.35, visible: true, tint: 'none' }, r);
      const o = out.sheets[k];
      o.opacity = Math.max(0.05, Math.min(1, +o.opacity || 0.35));
      o.rot = ((Math.round((+o.rot || 0) / 90) * 90) % 360 + 360) % 360;
      if (!(o.w > 0) || !(o.h > 0)) { o.w = 100; o.h = 100; }
    }
    return out;
  }
  let saveTimer = 0;
  function save(now) {
    clearTimeout(saveTimer);
    const id = st.projectId || projectId();
    if (!id || !PID.Store || !PID.Store.setMeta) return Promise.resolve(false);
    const run = async () => {
      const ok = await PID.Store.setMeta(META(id), Object.keys(st.data.sheets).length ? st.data : null);
      if (ok === false) toast('The underlay could not be saved (browser storage is full).', 'warn', { timeout: 5000 });
      return ok;
    };
    if (now) return run();
    return new Promise(res => { saveTimer = setTimeout(() => res(run()), 300); });
  }

  /* ================================================================================================================
   * Rendering
   * ============================================================================================================== */

  function layer() {
    const ed = E();
    const L = ed && ed.layers;
    if (!L || !L.sheet || !L.sheet.parentNode) return null;
    let g = L.sheet.parentNode.querySelector(':scope > #layer-underlay');
    if (!g) {
      g = PID.svg('g', { id: 'layer-underlay', 'aria-hidden': 'true', 'pointer-events': 'none' });
      L.sheet.parentNode.insertBefore(g, L.sheet.nextSibling);
    }
    return g;
  }
  function defs(g) {
    const S = PID.svg;
    const d = S('defs');
    const grey = S('filter', { id: 'ul-f-grey', 'color-interpolation-filters': 'sRGB' });
    grey.appendChild(S('feColorMatrix', { type: 'saturate', values: '0' }));
    // luminance L -> white … ink blue (#2563eb): c' = ink + (1 - ink) * L
    const ink = [0x25 / 255, 0x63 / 255, 0xeb / 255];
    const Lw = [0.2126, 0.7152, 0.0722];
    const row = k => Lw.map(w => r2((1 - ink[k]) * w * 1000) / 1000).concat([0, r2(ink[k] * 1000) / 1000]).join(' ');
    const blue = S('filter', { id: 'ul-f-blue', 'color-interpolation-filters': 'sRGB' });
    blue.appendChild(S('feColorMatrix', { type: 'matrix', values: `${row(0)} ${row(1)} ${row(2)} 0 0 0 1 0` }));
    d.append(grey, blue);
    g.appendChild(d);
  }
  /** Display box of a record (rotation by multiples of 90° swaps the sides). */
  function box(r) {
    const sw = r.rot % 180 ? r.h : r.w, sh = r.rot % 180 ? r.w : r.h;
    return { x: r.cx - sw / 2, y: r.cy - sh / 2, w: sw, h: sh };
  }
  function render() {
    PID.bus.emit('underlay:change');
    const g = layer();
    if (g) {
      g.textContent = '';
      const r = rec();
      if (r && r.visible) {
        defs(g);
        g.appendChild(PID.svg('image', {
          class: 'ul-image', href: r.href, x: r.cx - r.w / 2, y: r.cy - r.h / 2, width: r.w, height: r.h,
          preserveAspectRatio: 'none', opacity: r.opacity, filter: r.tint === 'grey' ? 'url(#ul-f-grey)' : r.tint === 'blue' ? 'url(#ul-f-blue)' : null,
          transform: r.rot ? `rotate(${r.rot} ${r.cx} ${r.cy})` : null, 'image-rendering': 'optimizeQuality',
        }));
      }
    }
    drawHandles();
    refreshChip();
    if (st.panel) refreshPanel();
  }

  function drawHandles() {
    const ed = E();
    if (!ed || !ed.overlayLayer) return;
    const g = ed.overlayLayer('underlay');
    g.textContent = '';
    const r = rec();
    if (!st.adjusting || !r) return;
    const b = box(r);
    const px = n => (ed.px ? ed.px(n) : n);
    g.appendChild(PID.svg('rect', { class: 'ul-frame', x: b.x, y: b.y, width: b.w, height: b.h, fill: 'none', 'vector-effect': 'non-scaling-stroke' }));
    const hs = px(9);
    for (const [cx, cy, k] of corners(b)) {
      g.appendChild(PID.svg('rect', { class: 'ul-handle', 'data-corner': k, x: cx - hs / 2, y: cy - hs / 2, width: hs, height: hs, 'vector-effect': 'non-scaling-stroke' }));
    }
    const label = `${r.name} · ${Math.round(scalePct(r))} %`;
    const t = PID.svg('text', { class: 'ul-tag', x: b.x + px(4), y: b.y - px(6), 'font-size': px(11) });
    t.textContent = label;
    g.appendChild(t);
  }
  const corners = b => [[b.x, b.y, 'nw'], [b.x + b.w, b.y, 'ne'], [b.x + b.w, b.y + b.h, 'se'], [b.x, b.y + b.h, 'sw']];
  /** Scale relative to the file's own size (1 px of the file = 1 drawing unit = 100 %). */
  const scalePct = r => (r.iw ? r.w / r.iw * 100 : 100);

  /* ================================================================================================================
   * Import
   * ============================================================================================================== */

  function svgSize(text) {
    try {
      const d = new DOMParser().parseFromString(text, 'image/svg+xml');
      const s = d.documentElement;
      if (!s || s.localName !== 'svg' || d.getElementsByTagName('parsererror').length) return null;
      const len = v => {
        const m = /^\s*([\d.]+)\s*(px|mm|cm|in|pt|pc)?\s*$/.exec(v || '');
        if (!m) return 0;
        const k = { px: 1, mm: PID.MM, cm: PID.MM * 10, in: 96, pt: 96 / 72, pc: 16 }[m[2] || 'px'];
        return +m[1] * k;
      };
      let w = len(s.getAttribute('width')), h = len(s.getAttribute('height'));
      const vb = (s.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
      if ((!w || !h) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
        if (w && !h) h = w * vb[3] / vb[2];
        else if (h && !w) w = h * vb[2] / vb[3];
        else { w = vb[2]; h = vb[3]; }
      }
      return w > 0 && h > 0 ? { w, h, hasViewBox: vb.length === 4 } : null;
    } catch (e) { return null; }
  }
  function toBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function imageSize(href) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 });
      img.onerror = () => resolve(null);
      img.src = href;
    });
  }

  /** Build a record from a File / {name, text} / {name, href}. */
  async function fromFile(file) {
    const name = (file && file.name) || 'underlay';
    const isSVG = /\.svgz?$/i.test(name) || /svg/.test((file && file.type) || '') || (file && typeof file.text === 'string' && /<svg[\s>]/i.test(file.text));
    if (file && file.size > MAX_BYTES) throw new Error(`the file is larger than ${Math.round(MAX_BYTES / 1048576)} MB`);
    let href, iw, ih, kind, mime;
    if (isSVG) {
      let text = typeof file.text === 'string' ? file.text : await UI.readText(file);
      if (!/<svg[\s>]/i.test(text)) throw new Error('this is not an SVG file');
      // an SVG shown as an image needs its namespace; scripts never run inside <image>
      if (!/xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/.test(text)) text = text.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      const size = svgSize(text);
      href = 'data:image/svg+xml;base64,' + toBase64(text);
      const nat = await imageSize(href);
      if (!nat && !size) throw new Error('the SVG could not be displayed');
      iw = size ? size.w : nat.w; ih = size ? size.h : nat.h;
      kind = 'svg'; mime = 'image/svg+xml';
    } else {
      href = file.href || await UI.readDataURL(file);
      if (!/^data:image\/(png|jpe?g|webp|gif|bmp)/i.test(href)) throw new Error('use an SVG, PNG, JPG, WebP, GIF or BMP image');
      const nat = await imageSize(href);
      if (!nat || !nat.w) throw new Error('the image could not be decoded');
      iw = nat.w; ih = nat.h;
      kind = 'raster'; mime = (/^data:([^;,]+)/.exec(href) || [])[1] || 'image/png';
    }
    const r = { name, kind, mime, href, iw, ih, rot: 0, opacity: 0.35, visible: true, tint: kind === 'svg' ? 'blue' : 'grey', addedAt: Date.now() };
    fit(r, 'sheet');
    return r;
  }

  /** Fit a record into the sheet paper ('sheet') or the drawing frame ('frame'), keeping its aspect ratio. */
  function fit(r, mode) {
    const d = doc();
    const sh = (d && d.sheet) || { width: 1587, height: 1123 };
    let area = { x: 0, y: 0, w: sh.width, h: sh.height };
    if (mode === 'frame' && PID.Sheet && PID.Sheet.frame && d) { try { area = PID.Sheet.frame(d) || area; } catch (e) { /* keep paper */ } }
    const rw = r.rot % 180 ? r.ih : r.iw, rh = r.rot % 180 ? r.iw : r.ih;
    const k = Math.min(area.w / rw, area.h / rh);
    r.w = r.iw * k; r.h = r.ih * k;
    r.cx = area.x + area.w / 2; r.cy = area.y + area.h / 2;
    return r;
  }

  async function importUnderlay(args) {
    args = args && typeof args === 'object' ? args : {};
    if (!doc()) return null;
    const file = args.file || await UI.pickFile('.svg,.png,.jpg,.jpeg,.webp,.gif,.bmp,image/svg+xml,image/png,image/jpeg,image/webp');
    if (!file) return null;
    let r;
    try { r = await fromFile(file); } catch (e) {
      toast(`The underlay could not be loaded: ${e.message}`, 'error', { timeout: 6000 });
      return null;
    }
    if (args.opacity) r.opacity = Math.max(0.05, Math.min(1, +args.opacity));
    if (!st.projectId) st.projectId = projectId();
    const had = !!rec();
    st.data.sheets[sheetKey()] = r;
    render();
    await save(true);
    try { if (PID.History && PID.History.log) PID.History.log('import', `${had ? 'Replaced' : 'Added'} trace underlay "${r.name}"`, { format: 'underlay', kind: r.kind }); } catch (e) { /* ignore */ }
    if (!args.silent) {
      toast(`Underlay "${r.name}" placed under the sheet — it is locked and never exported. Adjust it with View ▸ Trace underlay.`, 'success', { timeout: 5500 });
      openPanel();
    }
    return r;
  }

  function update(patch, opts = {}) {
    const r = rec();
    if (!r) return null;
    Object.assign(r, patch);
    render();
    if (opts.save !== false) save();
    return r;
  }

  async function remove(opts = {}) {
    const r = rec();
    if (!r) return false;
    if (!opts.silent) {
      const ok = await UI.confirm(`Remove the underlay "${r.name}" from this sheet? The drawing itself is not changed.`, { title: 'Remove underlay', okLabel: 'Remove', danger: true });
      if (!ok) return false;
    }
    stopAdjust();
    delete st.data.sheets[sheetKey()];
    closePanel();
    render();
    await save(true);
    if (!opts.silent) toast('Underlay removed.', 'info');
    return true;
  }

  /* ================================================================================================================
   * Move / scale tool
   * ============================================================================================================== */

  function hitTest(w) {
    const r = rec();
    if (!r) return null;
    const b = box(r);
    const ed = E();
    const tol = ed && ed.px ? ed.px(9) : 8;
    for (const [x, y, k] of corners(b)) if (Math.abs(w.x - x) <= tol && Math.abs(w.y - y) <= tol) return { kind: 'corner', corner: k };
    if (w.x >= b.x && w.x <= b.x + b.w && w.y >= b.y && w.y <= b.y + b.h) return { kind: 'body' };
    return null;
  }
  const CURSOR = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };

  const Tool = {
    cursor: 'move',
    hint: 'Underlay: drag to move · drag a corner to scale (Alt = from the centre) · arrows nudge (Shift ×10) · Enter or Esc when done',
    activate() { st.adjusting = true; render(); },
    deactivate() { st.adjusting = false; st.drag = null; render(); save(); },
    pointerDown(ev, ctx) {
      const r = rec();
      const h = r && hitTest(ctx.world);
      if (!h) { E().setTool('select'); return true; }
      const b = box(r);
      st.drag = { h, start: ctx.world, r0: Object.assign({}, r), b0: b };
      if (h.kind === 'corner') E().setCursor(CURSOR[h.corner]);
      return true;
    },
    pointerMove(ev, ctx) {
      const r = rec();
      if (!r) return false;
      const d = st.drag;
      if (!d) { const h = hitTest(ctx.world); E().setCursor(h ? (h.kind === 'corner' ? CURSOR[h.corner] : 'move') : 'default'); return true; }
      const dx = ctx.world.x - d.start.x, dy = ctx.world.y - d.start.y;
      if (d.h.kind === 'body') { r.cx = d.r0.cx + dx; r.cy = d.r0.cy + dy; }
      else {
        const b = d.b0, k = d.h.corner;
        const fromCentre = ev.altKey;
        const ax = fromCentre ? b.x + b.w / 2 : (k === 'nw' || k === 'sw' ? b.x + b.w : b.x);
        const ay = fromCentre ? b.y + b.h / 2 : (k === 'nw' || k === 'ne' ? b.y + b.h : b.y);
        const px = ctx.world.x, py = ctx.world.y;
        const span = (fromCentre ? 2 : 1);
        const sx = Math.abs(px - ax) * span / b.w, sy = Math.abs(py - ay) * span / b.h;
        const s = Math.max(0.02, Math.max(sx, sy));
        const nw = b.w * s, nh = b.h * s;
        r.w = d.r0.w * s; r.h = d.r0.h * s;
        if (fromCentre) { r.cx = d.r0.cx; r.cy = d.r0.cy; } else {
          r.cx = ax + (k === 'nw' || k === 'sw' ? -nw / 2 : nw / 2);
          r.cy = ay + (k === 'nw' || k === 'ne' ? -nh / 2 : nh / 2);
        }
      }
      render();
      return true;
    },
    pointerUp() { if (st.drag) { st.drag = null; save(); E().setCursor(''); } return true; },
    pointerCancel() { const d = st.drag; if (d) { Object.assign(rec() || {}, d.r0); st.drag = null; render(); } },
    keyDown(ev) {
      if (ev.key === 'Escape' || ev.key === 'Enter') { E().setTool('select'); return true; }
      const step = ev.shiftKey ? 10 : 1;
      const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
      if (mv) { const r = rec(); if (r) { r.cx += mv[0]; r.cy += mv[1]; render(); save(); } return true; }
      return false;
    },
  };

  function startAdjust() {
    const ed = E();
    if (!ed || !rec()) return false;
    const r = rec();
    if (!r.visible) { r.visible = true; save(); }
    return ed.setTool('underlay');
  }
  function stopAdjust() {
    const ed = E();
    if (ed && ed.tool === 'underlay') ed.setTool('select');
    st.adjusting = false;
  }

  /* ================================================================================================================
   * Chip + panel
   * ============================================================================================================== */

  function center() { return document.getElementById('center'); }

  function refreshChip() {
    const r = rec();
    const host = center();
    if (!host) return;
    if (!r) { if (st.chip) { st.chip.remove(); st.chip = null; } return; }
    if (!st.chip || !st.chip.isConnected) {
      st.chip = UI.el('div', { class: 'ul-chip', role: 'group', 'aria-label': 'Trace underlay' });
      host.appendChild(st.chip);
    }
    const c = st.chip;
    c.hidden = !!(st.in3d || st.inSim);
    c.textContent = '';
    c.classList.toggle('off', !r.visible);
    c.classList.toggle('adjusting', st.adjusting);
    const eye = UI.el('button', { type: 'button', class: 'ul-chip-btn', 'data-tip': r.visible ? 'Hide underlay (Alt+Shift+U)' : 'Show underlay (Alt+Shift+U)', 'aria-label': r.visible ? 'Hide underlay' : 'Show underlay', html: UI.icon(r.visible ? 'eye' : 'eye-off', 15), onClick: () => toggle() });
    const main = UI.el('button', { type: 'button', class: 'ul-chip-main', 'aria-haspopup': 'dialog', 'aria-expanded': String(!!st.panel), onClick: () => (st.panel ? closePanel() : openPanel()) },
      UI.el('span', { class: 'ul-chip-icon', html: UI.icon('trace', 15) }),
      UI.el('span', { class: 'ul-chip-text' }, st.adjusting ? 'Adjusting underlay' : 'Underlay'),
      UI.el('span', { class: 'ul-chip-val' }, `${Math.round(r.opacity * 100)} %`));
    c.append(eye, main);
    if (st.adjusting) c.appendChild(UI.el('button', { type: 'button', class: 'btn btn-primary btn-sm ul-chip-done', onClick: () => stopAdjust() }, 'Done'));
  }

  function openPanel() {
    const host = center();
    if (!host || !rec()) return;
    closePanel();
    st.panel = UI.el('div', { class: 'ul-panel', role: 'dialog', 'aria-label': 'Trace underlay' });
    host.appendChild(st.panel);
    refreshPanel();
    refreshChip();
    setTimeout(() => {
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', escKey, true);
    }, 0);
  }
  function closePanel() {
    if (!st.panel) return;
    st.panel.remove();
    st.panel = null;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escKey, true);
    refreshChip();
  }
  function outside(e) {
    if (!st.panel) return;
    if (st.panel.contains(e.target) || (st.chip && st.chip.contains(e.target))) return;
    if (UI.isModalOpen && UI.isModalOpen()) return;
    closePanel();
  }
  function escKey(e) { if (e.key === 'Escape' && st.panel && !(UI.isModalOpen && UI.isModalOpen())) { e.stopPropagation(); closePanel(); } }

  function refreshPanel() {
    const p = st.panel;
    const r = rec();
    if (!p) return;
    if (!r) { closePanel(); return; }
    const focusKey = document.activeElement && p.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    p.textContent = '';
    const el = UI.el;
    const head = el('div', { class: 'ul-head' },
      el('span', { class: 'ul-head-icon', html: UI.icon('trace', 16) }),
      el('div', { class: 'ul-head-text' },
        el('div', { class: 'ul-title truncate', title: r.name }, r.name),
        el('div', { class: 'ul-sub' }, `${r.kind === 'svg' ? 'SVG' : (r.mime || '').replace('image/', '').toUpperCase()} · ${Math.round(r.iw)} × ${Math.round(r.ih)} · locked, not exported`)),
      el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Close', html: UI.icon('x', 14), onClick: closePanel }));
    // opacity
    const val = el('span', { class: 'ul-val' }, `${Math.round(r.opacity * 100)} %`);
    const range = el('input', { type: 'range', class: 'ul-range', min: '5', max: '100', step: '1', value: String(Math.round(r.opacity * 100)), 'data-key': 'opacity', 'aria-label': 'Underlay opacity' });
    range.addEventListener('input', () => { val.textContent = `${range.value} %`; update({ opacity: +range.value / 100 }, { save: false }); });
    range.addEventListener('change', () => save());
    const vis = el('input', { type: 'checkbox', class: 'checkbox', id: 'ul-visible', 'data-key': 'visible' });
    vis.checked = !!r.visible;
    vis.addEventListener('change', () => update({ visible: vis.checked }));
    // tint
    const tint = el('div', { class: 'seg ul-seg', role: 'radiogroup', 'aria-label': 'Underlay colour' }, TINTS.map(([k, label, tip]) => el('button', {
      type: 'button', role: 'radio', 'aria-checked': String(r.tint === k), class: r.tint === k ? 'active' : null, title: tip, 'data-key': `tint-${k}`, onClick: () => update({ tint: k }),
    }, label)));
    // scale
    const scale = el('input', { type: 'number', class: 'input input-sm ul-num', min: '1', max: '5000', step: '1', value: String(Math.round(scalePct(r))), 'data-key': 'scale', 'aria-label': 'Scale in percent' });
    scale.addEventListener('change', () => {
      const pct = Math.max(1, Math.min(5000, +scale.value || 100));
      const k = pct / scalePct(r);
      update({ w: r.w * k, h: r.h * k });
    });
    const btn = (label, icon, onClick, tip, extra) => el('button', Object.assign({ type: 'button', class: 'btn btn-sm', title: tip || null, onClick }, extra || {}), icon ? el('span', { class: 'btn-icon', html: UI.icon(icon, 14) }) : null, label ? el('span', {}, label) : null);
    const rows = el('div', { class: 'ul-body' },
      el('div', { class: 'ul-row' }, el('label', { class: 'ul-lbl', for: 'ul-visible' }, 'Show'), el('div', { class: 'ul-ctl' }, el('label', { class: 'checkbox-label' }, vis, el('span', {}, 'Visible on the sheet')))),
      el('div', { class: 'ul-row' }, el('span', { class: 'ul-lbl' }, 'Opacity'), el('div', { class: 'ul-ctl ul-range-row' }, range, val)),
      el('div', { class: 'ul-row' }, el('span', { class: 'ul-lbl' }, 'Colour'), el('div', { class: 'ul-ctl' }, tint)),
      el('div', { class: 'ul-row' }, el('span', { class: 'ul-lbl' }, 'Scale'), el('div', { class: 'ul-ctl ul-inline' }, scale, el('span', { class: 'dim small' }, '%'),
        btn('', 'rotate-ccw', () => rotate(-90), 'Rotate 90° anticlockwise', { 'aria-label': 'Rotate anticlockwise', class: 'icon-btn sm ul-rot' }),
        btn('', 'rotate-cw', () => rotate(90), 'Rotate 90° clockwise', { 'aria-label': 'Rotate clockwise', class: 'icon-btn sm ul-rot' }))),
      el('div', { class: 'ul-row' }, el('span', { class: 'ul-lbl' }, 'Fit'), el('div', { class: 'ul-ctl ul-inline' },
        btn('Sheet', 'fit', () => update(fit(rec(), 'sheet')), 'Fit the underlay to the whole sheet'),
        btn('Frame', 'maximize', () => update(fit(rec(), 'frame')), 'Fit the underlay inside the drawing frame'))));
    const foot = el('div', { class: 'ul-foot' },
      st.adjusting
        ? btn('Done adjusting', 'check', () => stopAdjust(), 'Lock the underlay again (Enter)', { class: 'btn btn-sm btn-primary' })
        : btn('Move / scale…', 'pan', () => { startAdjust(); }, 'Unlock: drag to move, drag a corner to scale', { class: 'btn btn-sm btn-primary' }),
      el('span', { class: 'spacer' }),
      btn('Replace…', 'upload', () => { closePanel(); importUnderlay(); }, 'Load another file in its place'),
      btn('Remove', 'trash', () => remove(), 'Remove the underlay from this sheet', { class: 'btn btn-sm btn-ghost ul-danger' }));
    p.append(head, rows, foot);
    if (focusKey) { const f = p.querySelector(`[data-key="${focusKey}"]`); if (f) f.focus(); }
  }

  function rotate(deg) {
    const r = rec();
    if (!r) return;
    update({ rot: ((r.rot + deg) % 360 + 360) % 360 });
  }
  function toggle() {
    const r = rec();
    if (!r) return false;
    update({ visible: !r.visible });
    if (!r.visible && st.adjusting) stopAdjust();
    return true;
  }

  /* ================================================================================================================
   * Menu, commands, init
   * ============================================================================================================== */

  function menuItems(cmd) {
    return [
      cmd('underlay.import', rec() ? 'Replace underlay…' : 'Load underlay (SVG / PNG / JPG)…', 'trace'),
      cmd('underlay.toggle', 'Show underlay'),
      cmd('underlay.adjust', 'Move / scale underlay', 'pan'),
      cmd('underlay.panel', 'Underlay settings…', 'settings'),
      '-',
      cmd('underlay.remove', 'Remove underlay', 'trash'),
    ];
  }

  function init(hooks = {}) {
    const has = () => !!rec();
    const list = [
      ['underlay.import', { label: 'Trace underlay (SVG / PNG / JPG)…', icon: 'trace', group: 'file', enabled: () => !!doc(), run: a => importUnderlay(a) }],
      ['underlay.toggle', { label: 'Show trace underlay', icon: 'eye', group: 'view', shortcut: 'Alt+Shift+U', enabled: has, checked: () => !!(rec() && rec().visible), run: () => toggle() }],
      ['underlay.adjust', { label: 'Move / scale trace underlay', icon: 'pan', group: 'view', enabled: has, checked: () => st.adjusting, run: () => (st.adjusting ? (stopAdjust(), true) : startAdjust()) }],
      ['underlay.panel', { label: 'Trace underlay settings…', icon: 'settings', group: 'view', enabled: has, run: () => { openPanel(); return true; } }],
      ['underlay.remove', { label: 'Remove trace underlay', icon: 'trash', group: 'view', enabled: has, run: a => remove(a) }],
    ];
    if (typeof hooks.registerCommands === 'function') hooks.registerCommands(list);
    else list.forEach(([n, d]) => PID.Commands.register(n, d));
    const ed = E();
    if (ed && ed.registerTool) ed.registerTool('underlay', Tool);
    const sync = () => { if (projectId() !== st.projectId) load(); else render(); };
    bus.on('project:opened', () => load());
    bus.on('doc:loaded', e => { if (!e || e.reason !== 'sync') closePanel(); sync(); });
    bus.on('view:change', () => { if (st.adjusting) drawHandles(); });
    bus.on('tool:change', e => { if ((e && e.name) !== 'underlay' && st.adjusting) { st.adjusting = false; render(); } });
    bus.on('app:ready', () => sync());
    // the chip belongs to the 2D sheet: hidden while the 3D plant layout covers it
    bus.on('view3d:change', e => { st.in3d = !!(e && e.active); if (st.in3d) { closePanel(); stopAdjust(); } refreshChip(); });
    // the simulation bar takes the same corner while the simulation runs
    bus.on('sim:change', e => { st.inSim = !!(e && e.active); if (st.inSim) closePanel(); refreshChip(); });
    // the editor may rebuild its svg (fallback viewer, re-init): keep the layer in place
    bus.on('render:all', () => { const g = layer(); if (g && !g.childNodes.length && rec()) render(); });
  }

  PID.Underlay = {
    init, COMMAND_NAMES, menuItems,
    import: importUnderlay, fromFile, update, remove, toggle, fit, rotate,
    current: rec, startAdjust, stopAdjust, openPanel, closePanel,
    load, save, isAdjusting: () => st.adjusting,
    /** Underlay data of a project (for backups): Promise<{v, sheets}|null>. */
    async getProjectData(id) { try { return (PID.Store && await PID.Store.getMeta(META(id))) || null; } catch (e) { return null; } },
    async setProjectData(id, data) {
      const n = normalize(data);
      if (!Object.keys(n.sheets).length || !PID.Store) return false;
      const ok = await PID.Store.setMeta(META(id), n);
      if (id === st.projectId) { st.data = n; render(); }
      return ok !== false;
    },
    _state: () => st,
  };
})(window.PID);
