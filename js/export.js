/* P&ID Designer — export.js
 * Standalone SVG export, PNG export (1×–4×, white or transparent), print / save as PDF through a sheet-sized iframe,
 * project file export / import (.pid.json incl. versions and activity), and the Reports dialog (equipment list, line
 * list, instrument index, valve list) with sorting, filtering, row → sheet navigation, TSV copy and CSV download.
 * See ARCHITECTURE.md §9.
 *
 * Public API: PID.Export = { init, svgString(docJSON, opts), buildSVG(docJSON, opts), exportSVG(), exportPNG(opts),
 *   pngBlob(docJSON, opts), print(), printHTML(docJSON, opts), exportProject(args), importProject(fileOrData),
 *   parseImport(data, fileName), reports(tab), reportData(docOrJSON, opts), describeFunction(fn), toCSV(report),
 *   toTSV(report) }
 * svgString opts: {thumbnail, maxWidth=320, maxHeight, background='#ffffff'|'transparent'|color, area='sheet'|'drawing'
 *   |{x,y,w,h}, padding=20, xmlDecl=true, title}.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const C = PID.Commands;
  const MM = PID.MM;
  const f = PID.fmt;
  const FONT = (PID.Symbols && PID.Symbols.FONT) || 'Arial, Helvetica, sans-serif';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
  const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n';
  const FORMAT = 'pid-designer-project';
  const FORMAT_VERSION = 1;
  const PNG_SCALES = [1, 2, 3, 4];
  const MAX_SIDE = 16384;          // canvas limits that every current browser accepts
  const MAX_PIXELS = 120e6;
  const PREFS = { png: 'pid.export.png', project: 'pid.export.project', reports: 'pid.reports' };
  // CSS custom properties that may appear in rendered markup, resolved for standalone files (paper stays white)
  const CSS_VARS = { paper: '#ffffff', 'sym-paper': '#ffffff', ink: '#000000', panel: '#ffffff', text: '#000000', selection: '#2563eb' };

  const state = { inited: false, printFrame: null, reports: null };

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const doc = () => (PID.app && PID.app.doc) || null;
  const project = () => (PID.app && PID.app.project) || null;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const hasDoc = () => !!doc();

  function toast(message, type = 'info', opts) {
    try { return UI.toast(message, Object.assign({ type }, opts || {})); } catch (e) { return null; }
  }
  const prefs = {
    get(key, def) {
      try { const v = localStorage.getItem(key); return v ? Object.assign({}, def, JSON.parse(v)) : Object.assign({}, def); } catch (e) { return Object.assign({}, def); }
    },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable */ } },
  };

  /** Safe file name stem from the project name (or the drawing number). */
  function fileBase(name) {
    const d = doc();
    const p = project();
    let base = String(name || (p && p.name) || (d && d.sheet.titleBlock && d.sheet.titleBlock.drawingNo) || 'drawing');
    base = base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    return base.slice(0, 80) || 'drawing';
  }

  /** Activity log entry for the current project (History when present, else the store directly). */
  function logActivity(kind, text, data) {
    try {
      const H = PID.History;
      if (H && typeof H.log === 'function') return Promise.resolve(H.log(kind, text, data)).catch(() => null);
      const p = project();
      if (p && PID.Store && typeof PID.Store.addActivity === 'function') return Promise.resolve(PID.Store.addActivity(p.id, kind, text, data)).catch(() => null);
    } catch (e) { console.warn('[PID.Export] activity log failed:', e); }
    return Promise.resolve(null);
  }

  async function flushHistory() {
    const H = PID.History;
    if (H && typeof H.flush === 'function') {
      try { await H.flush(); } catch (e) { console.warn('[PID.Export] History.flush failed:', e); }
    }
  }

  /* ================================================================================================================
   * Standalone SVG
   * ============================================================================================================== */

  /** A throw-away document (never touches the bus or the library) for docJSON / a PID.Doc / a JSON string. */
  function exportDoc(src) {
    let json = src;
    if (json === undefined || json === null) { const d = doc(); json = d ? d.toJSON() : PID.Model.defaultDoc(); }
    else if (json instanceof PID.Doc) json = json.toJSON();
    else if (typeof json === 'string') { try { json = JSON.parse(json); } catch (e) { json = PID.Model.defaultDoc(); } }
    return new PID.Doc(json, { silent: true });
  }

  /** Pictures inside the app (thumbnails, previews) show what the screen shows. Everything that leaves it is as printed:
   *  without the layers that do not print. */
  const onScreen = opts => !!(opts && (opts.thumbnail || opts.screen));

  /** World rectangle that is exported: the sheet, the drawing bounds (+padding) or an explicit box. */
  function exportArea(d, opts = {}) {
    const sh = d.sheet;
    if (isObj(opts.area) && +opts.area.w > 0 && +opts.area.h > 0) return { x: +opts.area.x || 0, y: +opts.area.y || 0, w: +opts.area.w, h: +opts.area.h };
    if (opts.area === 'drawing') {
      const b = PID.LayerLib[onScreen(opts) ? 'visibleBounds' : 'printedBounds'](d);
      if (b && b.w > 0 && b.h > 0) {
        const pad = opts.padding !== undefined ? Math.max(0, +opts.padding || 0) : 20;
        return { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
      }
    }
    return { x: 0, y: 0, w: sh.width, h: sh.height };
  }

  function backgroundOf(opts) {
    const b = opts.background;
    if (b === undefined || b === null || b === true || b === 'white') return '#ffffff';
    if (b === false || b === 'transparent' || b === 'none') return null;
    return String(b);
  }

  // Rendering happens in an invisible, attached host so that modules measuring text (getBBox) get real values.
  let hostEl = null;
  function offscreenHost() {
    if (hostEl && hostEl.isConnected) return hostEl;
    hostEl = document.createElement('div');
    hostEl.className = 'pid-export-host';
    hostEl.setAttribute('aria-hidden', 'true');
    hostEl.style.cssText = 'position:fixed;left:-100000px;top:0;width:10px;height:10px;overflow:hidden;visibility:hidden;pointer-events:none;';
    (document.body || document.documentElement).appendChild(hostEl);
    return hostEl;
  }

  function renderSheet(d, g, transparent, screen) {
    if (PID.Sheet && typeof PID.Sheet.render === 'function') {
      try {
        PID.Sheet.render(d, g, { shadow: false, export: true, paper: !transparent, screen });
        return;
      } catch (e) {
        console.error('[PID.Export] sheet render failed:', e);
        g.textContent = '';
      }
    }
    // fallback frame when the sheet module is unavailable
    const sh = d.sheet;
    if (sh.showBorder !== false) {
      g.appendChild(PID.svg('rect', { x: 10, y: 10, width: sh.width - 20, height: sh.height - 20, fill: 'none', stroke: '#000000', 'stroke-width': 1.2 }));
    }
  }

  const VAR_RE = /var\(\s*--([\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/g;
  function resolveVars(value) {
    return value.replace(VAR_RE, (m, name, fallback) => CSS_VARS[name] || (fallback && fallback.trim()) || '#000000');
  }

  /** Make rendered markup self-contained: no hit helpers, no CSS variables, no references to missing defs. */
  function cleanSVG(svg, transparent) {
    svg.querySelectorAll('.hit, .handle, .selection-box').forEach(n => n.remove());
    if (transparent) svg.querySelectorAll('.paper, .sheet-paper, .pid-paper, [data-role="paper"]').forEach(n => n.remove());
    const ids = new Set(Array.from(svg.querySelectorAll('[id]')).map(n => n.id));
    svg.querySelectorAll('*').forEach(n => {
      for (const attr of ['fill', 'stroke', 'color', 'stop-color', 'style']) {
        const v = n.getAttribute(attr);
        if (v && v.indexOf('var(') >= 0) n.setAttribute(attr, resolveVars(v));
      }
      for (const attr of ['filter', 'clip-path', 'mask']) {
        const v = n.getAttribute(attr);
        const m = v && /url\(\s*['"]?#([^)'"]+)['"]?\s*\)/.exec(v);
        if (m && !ids.has(m[1])) n.removeAttribute(attr);
      }
    });
  }

  /** Build the export <svg> element. Returns {svg, area, doc}. */
  function buildSVG(src, opts = {}) {
    const d = exportDoc(src);
    const area = exportArea(d, opts);
    const bg = backgroundOf(opts);
    const svg = document.createElementNS(PID.svgNS, 'svg');
    svg.setAttributeNS(XMLNS_NS, 'xmlns', PID.svgNS);
    svg.setAttribute('version', '1.1');
    svg.setAttribute('viewBox', [area.x, area.y, area.w, area.h].map(v => f(v, 3)).join(' '));
    svg.setAttribute('font-family', FONT);
    svg.setAttribute('class', 'pid-export');
    if (opts.thumbnail) {
      const maxW = +opts.maxWidth > 0 ? +opts.maxWidth : 320;
      const maxH = +opts.maxHeight > 0 ? +opts.maxHeight : Infinity;
      const k = Math.min(maxW / area.w, maxH / area.h);
      svg.setAttribute('width', String(Math.max(1, Math.round(area.w * k))));
      svg.setAttribute('height', String(Math.max(1, Math.round(area.h * k))));
    } else if (+opts.pixelWidth > 0 && +opts.pixelHeight > 0) {
      svg.setAttribute('width', String(Math.round(+opts.pixelWidth)));
      svg.setAttribute('height', String(Math.round(+opts.pixelHeight)));
    } else {
      svg.setAttribute('width', `${f(area.w / MM, 2)}mm`);
      svg.setAttribute('height', `${f(area.h / MM, 2)}mm`);
    }
    if (!opts.thumbnail) {
      const tb = d.sheet.titleBlock || {};
      const title = opts.title || [tb.drawingNo, tb.title].filter(Boolean).join(' — ') || fileBase();
      svg.appendChild(PID.svg('title', { text: title }));
      svg.appendChild(PID.svg('desc', { text: `Created with P&ID Designer ${PID.version || ''}`.trim() }));
    }
    if (bg) svg.appendChild(PID.svg('rect', { class: 'pid-background', x: area.x, y: area.y, width: area.w, height: area.h, fill: bg }));

    const host = offscreenHost();
    host.appendChild(svg);
    try {
      if (opts.area !== 'drawing' && opts.sheet !== false) {
        const gs = PID.svg('g', { class: 'pid-sheet' });
        svg.appendChild(gs);
        renderSheet(d, gs, !bg, onScreen(opts));
      }
      const gi = PID.svg('g', { class: 'pid-items' });
      svg.appendChild(gi);
      try { PID.Render.renderStatic(d, gi, { jumps: true, output: !onScreen(opts), screen: onScreen(opts) }); } catch (e) { console.error('[PID.Export] drawing render failed:', e); }
    } finally {
      svg.remove();
    }
    cleanSVG(svg, !bg);
    if (svg.querySelector('image')) svg.setAttributeNS(XMLNS_NS, 'xmlns:xlink', PID.xlinkNS);
    // embedded style (added after rendering so it never applies to the page while the svg is attached)
    const style = PID.svg('style', { type: 'text/css' });
    style.textContent = `text{font-family:${FONT};}`;
    const firstContent = Array.from(svg.childNodes).find(n => n.nodeName !== 'title' && n.nodeName !== 'desc') || null;
    svg.insertBefore(style, firstContent);
    return { svg, area, doc: d };
  }

  const serialize = el => new XMLSerializer().serializeToString(el);

  /** Standalone SVG markup of a document (sheet frame + drawing, white paper, no grid or editor overlay). */
  function svgString(src, opts = {}) {
    try {
      const { svg } = buildSVG(src, opts || {});
      const s = serialize(svg);
      return opts && (opts.thumbnail || opts.xmlDecl === false) ? s : XML_DECL + s;
    } catch (e) {
      console.error('[PID.Export] svgString failed:', e);
      return '';
    }
  }

  function exportSVG() {
    const d = doc();
    if (!d) return false;
    const s = svgString(d);
    if (!s) { toast('The drawing could not be exported.', 'error'); return false; }
    const name = `${fileBase()}.svg`;
    UI.download(name, s, 'image/svg+xml');
    logActivity('export', 'Exported drawing as SVG', { format: 'svg', file: name });
    toast(`Exported ${name}`, 'success');
    return true;
  }

  /* ================================================================================================================
   * PNG
   * ============================================================================================================== */

  function loadSVGImage(markup) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('The browser could not rasterise the drawing.'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
    });
  }

  const pixelSize = (area, scale) => ({ w: Math.max(1, Math.round(area.w * scale)), h: Math.max(1, Math.round(area.h * scale)) });
  const fitsCanvas = px => px.w <= MAX_SIDE && px.h <= MAX_SIDE && px.w * px.h <= MAX_PIXELS;

  /** PNG Blob of a document. opts: {scale=1 (1 = 96 dpi), background ('white'|'transparent'|color), area, dpi=true}. */
  async function pngBlob(src, opts = {}) {
    const scale = PID.clamp(+opts.scale || 1, 0.05, 8);
    const built = buildSVG(src, { background: opts.background, area: opts.area, padding: opts.padding });
    const px = pixelSize(built.area, scale);
    if (!fitsCanvas(px)) throw new Error(`The image would be ${px.w} × ${px.h} px — too large. Choose a lower resolution.`);
    built.svg.setAttribute('width', String(px.w));
    built.svg.setAttribute('height', String(px.h));
    const img = await loadSVGImage(serialize(built.svg));
    if (img.decode) { try { await img.decode(); } catch (e) { /* already decoded */ } }
    const canvas = document.createElement('canvas');
    canvas.width = px.w;
    canvas.height = px.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The browser could not allocate an image of this size.');
    ctx.drawImage(img, 0, 0, px.w, px.h);
    const blob = await new Promise((resolve, reject) => {
      try { canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The PNG image could not be encoded.'))), 'image/png'); } catch (e) { reject(e); }
    });
    canvas.width = canvas.height = 0; // release the bitmap early
    const out = opts.dpi === false ? blob : await setPngDpi(blob, 96 * scale);
    out.pixelWidth = px.w;
    out.pixelHeight = px.h;
    return out;
  }

  // --- PNG pHYs chunk (physical resolution) so the image prints at the sheet's real size ---
  let CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c >>> 0;
      }
    }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  const readU32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  function writeU32(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }

  async function setPngDpi(blob, dpi) {
    try {
      const buf = new Uint8Array(await blob.arrayBuffer());
      if (buf.length < 33 || buf[0] !== 0x89 || buf[1] !== 0x50) return blob;
      for (let off = 8; off + 8 <= buf.length;) {
        const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
        if (type === 'pHYs') return blob;
        if (type === 'IDAT' || type === 'IEND') break;
        off += 12 + readU32(buf, off);
      }
      const ppm = Math.round(dpi / 0.0254);
      const chunk = new Uint8Array(21);
      writeU32(chunk, 0, 9);
      chunk.set([0x70, 0x48, 0x59, 0x73], 4); // 'pHYs'
      writeU32(chunk, 8, ppm);
      writeU32(chunk, 12, ppm);
      chunk[16] = 1; // unit: metre
      writeU32(chunk, 17, crc32(chunk.subarray(4, 17)));
      const ihdrEnd = 8 + 12 + readU32(buf, 8);
      const out = new Uint8Array(buf.length + chunk.length);
      out.set(buf.subarray(0, ihdrEnd), 0);
      out.set(chunk, ihdrEnd);
      out.set(buf.subarray(ihdrEnd), ihdrEnd + chunk.length);
      return new Blob([out], { type: 'image/png' });
    } catch (e) {
      return blob;
    }
  }

  async function runPngExport(opts) {
    const d = doc();
    if (!d) return false;
    const blob = await pngBlob(d, opts);
    const name = `${fileBase()}${opts.area === 'drawing' ? ' (drawing)' : ''}.png`;
    UI.download(name, blob, 'image/png');
    logActivity('export', `Exported PNG image (${opts.scale}×, ${blob.pixelWidth} × ${blob.pixelHeight} px)`, {
      format: 'png', file: name, scale: opts.scale, background: opts.background, area: opts.area || 'sheet',
    });
    toast(`Exported ${name} (${blob.pixelWidth} × ${blob.pixelHeight} px)`, 'success');
    return true;
  }

  /** exportPNG() shows the options dialog; exportPNG(2) / exportPNG({scale, background, area}) exports directly. */
  function exportPNG(arg) {
    const d = doc();
    if (!d) return false;
    if (typeof arg === 'number' || (isObj(arg) && arg.scale)) {
      const opts = typeof arg === 'number' ? { scale: arg } : Object.assign({}, arg);
      opts.scale = +opts.scale || 1;
      return runPngExport(opts).catch(e => { console.error('[PID.Export] PNG export failed:', e); toast(e.message || 'PNG export failed.', 'error'); return false; });
    }
    showPngDialog();
    return true;
  }

  /** Segmented control: returns {el, get(), set(v)}; options [{value, label, title?, disabled?}]. */
  function segmented(options, value, onChange, cls = '') {
    let cur = value;
    const el = UI.el('div', { class: ['seg', 'block', cls], role: 'radiogroup' });
    const btns = options.map(o => {
      const b = UI.el('button', { type: 'button', role: 'radio', 'aria-checked': 'false', title: o.title || null, disabled: !!o.disabled }, o.label);
      b.addEventListener('click', () => { set(o.value); if (onChange) onChange(o.value); });
      el.appendChild(b);
      return b;
    });
    function set(v) {
      cur = v;
      options.forEach((o, i) => {
        const on = o.value === v;
        btns[i].setAttribute('aria-pressed', String(on));
        btns[i].setAttribute('aria-checked', String(on));
      });
    }
    set(cur);
    return { el, get: () => cur, set, buttons: btns };
  }

  function showPngDialog() {
    const d = doc();
    if (!d) return;
    const p = prefs.get(PREFS.png, { scale: 2, background: 'white', area: 'sheet' });
    const sheetArea = { x: 0, y: 0, w: d.sheet.width, h: d.sheet.height };
    const bounds = PID.LayerLib.printedBounds(d);
    const drawingArea = bounds ? { w: bounds.w + 40, h: bounds.h + 40 } : null;
    if (!drawingArea) p.area = 'sheet';
    const areaBox = () => (p.area === 'drawing' && drawingArea ? drawingArea : sheetArea);

    const choiceWrap = UI.el('div', { class: 'xp-choices', role: 'radiogroup', 'aria-label': 'Resolution' });
    const choices = PNG_SCALES.map(s => {
      const b = UI.el('button', { type: 'button', class: 'xp-choice', role: 'radio' },
        UI.el('span', { class: 'xp-big' }, `${s}×`),
        UI.el('span', { class: 'xp-sub' }, `${96 * s} dpi`),
        UI.el('span', { class: 'xp-dim mono' }, ''));
      b.addEventListener('click', () => { p.scale = s; update(); });
      choiceWrap.appendChild(b);
      return { b, s };
    });
    const bg = segmented([{ value: 'white', label: 'White' }, { value: 'transparent', label: 'Transparent' }], p.background, v => { p.background = v; update(); });
    const area = segmented([
      { value: 'sheet', label: 'Whole sheet', title: 'Sheet with border, title block and legend' },
      { value: 'drawing', label: 'Drawing only', title: 'Only the drawn items, cropped to their extent', disabled: !drawingArea },
    ], p.area, v => { p.area = v; update(); });
    const summary = UI.el('div', { class: 'xp-summary' });

    function update() {
      const box = areaBox();
      let best = null;
      choices.forEach(({ b, s }) => {
        const px = pixelSize(box, s);
        const ok = fitsCanvas(px);
        b.disabled = !ok;
        b.title = ok ? `${px.w} × ${px.h} px` : 'Too large for this sheet size';
        b.querySelector('.xp-dim').textContent = `${px.w} × ${px.h}`;
        if (ok) best = s;
      });
      if (!fitsCanvas(pixelSize(box, p.scale))) p.scale = best || 1;
      choices.forEach(({ b, s }) => { b.setAttribute('aria-pressed', String(s === p.scale)); b.setAttribute('aria-checked', String(s === p.scale)); });
      const px = pixelSize(box, p.scale);
      const mp = px.w * px.h / 1e6;
      summary.textContent = `${px.w} × ${px.h} px · ${mp >= 10 ? Math.round(mp) : mp.toFixed(1)} MP · ${96 * p.scale} dpi · ` +
        `prints at ${f(box.w / MM, 0)} × ${f(box.h / MM, 0)} mm`;
    }
    update();

    const body = UI.el('div', { class: 'xp-form' },
      UI.el('div', { class: 'xp-field' }, UI.el('div', { class: 'field-label' }, 'Resolution'), choiceWrap),
      UI.el('div', { class: 'xp-row' },
        UI.el('div', { class: 'xp-field' }, UI.el('div', { class: 'field-label' }, 'Background'), bg.el),
        UI.el('div', { class: 'xp-field' }, UI.el('div', { class: 'field-label' }, 'Area'), area.el)),
      summary);
    UI.modal({
      title: 'Export PNG image', body, width: 480, className: 'modal-export',
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Export PNG', primary: true, icon: 'download',
          onClick: async () => {
            prefs.set(PREFS.png, { scale: p.scale, background: p.background, area: p.area });
            try {
              return await runPngExport({ scale: p.scale, background: p.background, area: p.area });
            } catch (e) {
              console.error('[PID.Export] PNG export failed:', e);
              toast(e && e.message ? e.message : 'PNG export failed.', 'error', { timeout: 6000 });
              return false;
            }
          },
        },
      ],
    });
  }

  /* ================================================================================================================
   * Print / PDF
   * ============================================================================================================== */

  /** A complete HTML document with the sheet at its exact paper size (@page size, no margins). */
  function printHTML(src, opts = {}) {
    const { svg, area, doc: d } = buildSVG(src, { background: '#ffffff' });
    const wmm = area.w / MM, hmm = area.h / MM;
    svg.setAttribute('width', `${f(wmm, 3)}mm`);
    svg.setAttribute('height', `${f(hmm, 3)}mm`);
    const tb = d.sheet.titleBlock || {};
    const title = opts.title || [fileBase(), tb.drawingNo, tb.rev ? `Rev ${tb.rev}` : ''].filter(Boolean).join(' ');
    // the svg is 0.3 mm shorter than the page: rounding must never push it onto a second sheet
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${PID.escapeHTML(title)}</title><style>
@page { size: ${f(wmm, 2)}mm ${f(hmm, 2)}mm; margin: 0; }
html, body { margin: 0; padding: 0; background: #ffffff; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
svg { display: block; width: ${f(wmm, 2)}mm; height: ${f(Math.max(1, hmm - 0.3), 2)}mm; overflow: hidden; }
</style></head><body>${serialize(svg)}</body></html>`;
  }

  function removePrintFrame() {
    if (state.printFrame) { state.printFrame.remove(); state.printFrame = null; }
  }

  /** Print the sheet through a hidden iframe sized to the paper; "Save as PDF" in the dialog creates a PDF. */
  function print() {
    const d = doc();
    if (!d) return false;
    removePrintFrame();
    let html;
    const title = fileBase();
    try { html = printHTML(d, { title }); } catch (e) {
      console.error('[PID.Export] print failed:', e);
      toast('The drawing could not be prepared for printing.', 'error');
      return false;
    }
    const frame = document.createElement('iframe');
    frame.className = 'pid-print-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('title', 'Print preview');
    frame.tabIndex = -1;
    frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${Math.ceil(d.sheet.width)}px;height:${Math.ceil(d.sheet.height)}px;border:0;`;
    document.body.appendChild(frame);
    state.printFrame = frame;
    const win = frame.contentWindow;
    const fdoc = win.document;
    fdoc.open();
    fdoc.write(html);
    fdoc.close();
    const prevTitle = document.title;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.title = prevTitle;
      setTimeout(() => { if (state.printFrame === frame) removePrintFrame(); }, 500);
    };
    const go = () => {
      try {
        document.title = title; // most browsers suggest the title as the PDF file name
        win.addEventListener('afterprint', cleanup, { once: true });
        win.focus();
        win.print();
      } catch (e) {
        console.error('[PID.Export] print failed:', e);
        toast('Printing is not available in this browser.', 'error');
        cleanup();
        return;
      }
      setTimeout(cleanup, 60000); // non-blocking print implementations
      logActivity('export', 'Printed / saved the drawing as PDF', { format: 'print', size: d.sheet.size, orientation: d.sheet.orientation });
    };
    if (fdoc.readyState === 'complete') setTimeout(go, 60);
    else win.addEventListener('load', () => setTimeout(go, 60), { once: true });
    return true;
  }

  /* ================================================================================================================
   * Project file export / import
   * ============================================================================================================== */

  function projectOptionsDialog(meta, counts) {
    return new Promise(resolve => {
      const p = prefs.get(PREFS.project, { versions: true, activity: false });
      let result = null;
      const mk = (key, label, count, noun, nouns) => {
        const box = UI.el('input', { type: 'checkbox', class: 'checkbox', checked: !!p[key] && count > 0, disabled: !count });
        const row = UI.el('label', { class: ['checkbox-label', 'xp-check', count ? '' : 'disabled'] }, box,
          UI.el('span', { class: 'xp-check-text' }, label, UI.el('span', { class: 'xp-check-count' }, count ? plural(count, noun, nouns) : `no ${nouns || noun + 's'}`)));
        return { box, row };
      };
      const v = mk('versions', 'Include saved versions', counts.versions, 'version');
      const a = mk('activity', 'Include the activity log', counts.activity, 'entry', 'entries');
      const body = UI.el('div', { class: 'xp-form' },
        UI.el('div', { class: 'xp-file' }, UI.el('span', { class: 'xp-file-icon', html: UI.icon('file-text', 18) }),
          UI.el('div', { class: 'xp-file-text' }, UI.el('div', { class: 'xp-file-name' }, `${fileBase(meta.name)}.pid.json`),
            UI.el('div', { class: 'xp-file-sub' }, 'Drawing, sheet settings and embedded custom components'))),
        UI.el('div', { class: 'xp-checks' }, v.row, a.row),
        UI.el('div', { class: 'form-note' }, 'Import the file with File › Import project… in any browser to continue working on it.'));
      UI.modal({
        title: 'Export project file', body, width: 460, className: 'modal-export',
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Export', primary: true, icon: 'download',
            onClick: () => {
              result = { versions: v.box.checked, activity: a.box.checked };
              prefs.set(PREFS.project, { versions: counts.versions ? result.versions : !!p.versions, activity: counts.activity ? result.activity : !!p.activity });
            },
          },
        ],
        onClose: () => resolve(result),
      });
    });
  }

  /** Download '<project>.pid.json'. args: {projectId?, versions?, activity?, silent?} (silent = no dialog). */
  async function exportProject(args) {
    args = isObj(args) ? args : {};
    const S = PID.Store;
    const cur = project();
    const pid = args.projectId || (cur && cur.id) || null;
    const isCur = !!(cur && pid === cur.id);
    if (isCur) await flushHistory();
    const storeOk = !!(S && S.backend && typeof S.getProject === 'function');
    let rec = null;
    if (pid && storeOk) { try { rec = await S.getProject(pid); } catch (e) { rec = null; } }
    const d = doc();
    const docJSON = isCur || !pid ? (d ? d.toJSON() : null) : rec && rec.doc; // never the open drawing under another project's name
    if (!docJSON) { toast('There is no drawing to export.', 'error'); return false; }
    const meta = Object.assign({ name: 'Untitled project', description: '' }, rec || cur || {});

    let versionList = [], activityCount = 0;
    if (pid && storeOk) {
      try { versionList = (await S.listVersions(pid)) || []; } catch (e) { versionList = []; }
      try { activityCount = typeof S.countActivity === 'function' ? (await S.countActivity(pid)) || 0 : 0; } catch (e) { activityCount = 0; }
    }
    let choice = { versions: args.versions !== undefined ? !!args.versions : true, activity: !!args.activity };
    if (!args.silent && (versionList.length || activityCount)) {
      choice = await projectOptionsDialog(meta, { versions: versionList.length, activity: activityCount });
      if (!choice) return false;
    }

    const payload = {
      format: FORMAT, version: FORMAT_VERSION, app: PID.version || '1.0.0', exportedAt: new Date().toISOString(),
      project: { name: meta.name, description: meta.description || '', createdAt: meta.createdAt || null, updatedAt: meta.updatedAt || null },
      sync: null, // which state it is (js/share.js); before the drawing, so that the beginning of the file tells
      doc: docJSON,
    };
    if (choice.versions && versionList.length) {
      const full = await Promise.all(versionList.map(v => S.getVersion(v.id).catch(() => null)));
      payload.versions = full.filter(v => v && v.doc).map(v => ({
        key: v.local ? undefined : v.key || v.id, edited: v.edited || 0, by: v.by || '', name: v.name, note: v.note || '', createdAt: v.createdAt, auto: !!v.auto, revision: v.revision || null, doc: v.doc,
        thumb: typeof v.thumb === 'string' && v.thumb.length < 400000 ? v.thumb : '',
      }));
    }
    if (choice.activity && activityCount) {
      const list = (await S.listActivity(pid, { limit: 100000 })) || [];
      payload.activity = list.map(r => ({ time: r.time, kind: r.kind, text: r.text, data: r.data || {} }));
    }
    if (PID.Underlay && pid && PID.Underlay.getProjectData) { // pictures under the sheets for tracing
      const ul = await PID.Underlay.getProjectData(pid);
      if (ul && ul.sheets && Object.keys(ul.sheets).length) payload.underlay = ul;
    }
    if (pid && storeOk && PID.Share) { // changes made to the copy can come back (js/share.js)
      if (project() && project().id === pid) payload.doc = doc().toJSON(); // as it is now: the questions above took a while
      await PID.Share.stamp(pid, payload, { share: rec && rec.share });
    }
    let text = JSON.stringify(payload, null, 2);
    if (text.length > 2e6) text = JSON.stringify(payload); // keep big files compact
    const name = `${fileBase(meta.name)}.pid.json`;
    UI.download(name, text, 'application/json');
    const extra = [payload.versions ? plural(payload.versions.length, 'version') : '', payload.activity ? plural(payload.activity.length, 'log entry', 'log entries') : ''].filter(Boolean).join(', ');
    const msg = `Exported project file${extra ? ` (${extra})` : ''}`;
    if (isCur || !pid) logActivity('export', msg, { format: 'json', file: name });
    else if (S && typeof S.addActivity === 'function') S.addActivity(pid, 'export', msg, { format: 'json', file: name });
    toast(`Exported ${name}`, 'success');
    return true;
  }

  /** A time in a file, or null when it cannot be one: nothing in a file is from tomorrow. */
  const timeOf = v => { const n = +v; return n > 0 && n < Date.now() ? n : null; };
  /** Understand an imported file: project file, Projects' fallback format, a version/project record or a bare doc.
   *  Returns {doc, name, description, createdAt, versions, activity, dropped, warning} or {error}. */
  function parseImport(data, fileName) {
    if (!isObj(data)) return { error: 'This file does not contain a P&ID project.' };
    let docJSON = null, meta = {}, versions = [], activity = [], warning = '';
    if ((data.format === FORMAT || data.format === 'pid-designer') && isObj(data.doc)) {
      docJSON = data.doc;
      meta = isObj(data.project) ? data.project : {};
      try { versions = PID.Share ? PID.Share.versionsOf(data) : Array.isArray(data.versions) ? data.versions : []; } catch (e) { /* the drawing is damaged: said below */ }
      activity = Array.isArray(data.activity) ? data.activity : [];
      if (data.format === FORMAT && +data.version > FORMAT_VERSION) warning = 'This file was written by a newer version of P&ID Designer; some details may be lost.';
    } else if (Array.isArray(data.items)) {
      docJSON = data;
    } else if (isObj(data.doc) && Array.isArray(data.doc.items)) {
      docJSON = data.doc;
      meta = { name: data.name, description: data.description || data.note || '', createdAt: data.createdAt };
    }
    if (!isObj(docJSON) || !Array.isArray(docJSON.items)) return { error: 'This file does not contain a P&ID drawing.' };
    if (!warning && PID.Model.schemaOf(docJSON) > PID.Model.SCHEMA) warning = 'This drawing was made with a newer version of P&ID Designer; some details may be lost.';
    const norm = d => new PID.Doc(d, { silent: true }).toJSON();
    const total = d => { const r = PID.Model.inspect(d); return r.items + r.lost; }; // on all sheets
    let main;
    try { main = norm(docJSON); } catch (e) { return { error: 'The drawing in this file is damaged and cannot be opened.' }; }
    const stem = String(fileName || '').replace(/\.pid\.json$/i, '').replace(/\.json$/i, '').trim();
    const cleanVersions = [];
    for (const v of versions) {
      if (!isObj(v) || !isObj(v.doc) || !Array.isArray(v.doc.items)) continue; // it would come in as an empty drawing
      try {
        cleanVersions.push({
          key: typeof v.key === 'string' && v.key.length < 60 ? v.key : undefined, edited: +v.edited || 0, by: String(v.by || ''),
          name: String(v.name || 'Version'), note: String(v.note || ''), createdAt: timeOf(v.createdAt) || Date.now(), auto: !!v.auto,
          revision: isObj(v.revision) ? v.revision : null, doc: norm(v.doc), thumb: typeof v.thumb === 'string' ? v.thumb : '',
        });
      } catch (e) { /* skip a damaged version */ }
    }
    const lost = (docJSON !== data && Array.isArray(data.versions) ? data.versions.length : 0) - cleanVersions.length;
    if (lost > 0) warning = `${warning ? `${warning} ` : ''}${plural(lost, 'saved version')} in this file could not be read and ${lost === 1 ? 'was' : 'were'} left out.`;
    return {
      doc: main,
      name: String(meta.name || stem || tbName(main) || 'Imported project').trim().slice(0, 160) || 'Imported project',
      description: String(meta.description || ''),
      createdAt: timeOf(meta.createdAt),
      versions: cleanVersions,
      activity: activity.filter(r => isObj(r) && r.kind),
      dropped: Math.max(0, total(docJSON) - total(main)),
      warning,
    };
  }

  /** Project name written in a drawing's title block (ignoring the default placeholder). */
  function tbName(json) {
    const tb = (json && json.sheet && json.sheet.titleBlock) || {};
    const n = String(tb.project || '').trim();
    return n && !/^untitled project$/i.test(n) ? n : '';
  }

  /** Pick (or take) a project file and import it as a NEW project. Resolves the project record or null.
   *  opts.ask: when the project is here already, the changes in the file may go into it instead. opts.own: it becomes a project
   *  of its own (else it does only when it is here already). opts.keepName: as it is in the file, also when there is another
   *  project of that name: other computers use the file too. */
  async function importProject(src, opts = {}) {
    let file = typeof Blob !== 'undefined' && src instanceof Blob ? src : null;
    let data = isObj(src) && !file ? src : null;
    if (!file && !data) {
      file = await UI.pickFile('.json,.pid.json,application/json');
      if (!file) return null;
    }
    const fileName = (file && file.name) || '';
    if (file) {
      try { data = JSON.parse(await UI.readText(file)); } catch (e) { toast(`"${fileName}" is not a valid project file (JSON could not be read).`, 'error'); return null; }
    }
    const parsed = parseImport(data, fileName);
    if (parsed.error) { toast(parsed.error, 'error', { timeout: 6000 }); return null; }
    try {
      const share = PID.Share && isObj(data.doc) ? PID.Share : null, have = share && !opts.own ? await share.projectOf(data) : null;
      if (have && opts.ask) {
        const link = PID.FileLink ? await PID.FileLink.linkOf(have.id) : null, c = await share.known(fileName || 'The file', have, link && link.name);
        if (!c || (c === 'take' && !(await PID.Projects.open(have.id)))) return null;
        if (c === 'take') { await share.mergeFile(file || { name: 'the file' }, data); return PID.Projects.current(); }
      }
      // it is not here, but it is in the projects folder, and there it would get the same file
      const twin = share && !have && opts.ask && PID.Folder ? await PID.Folder.find(String((isObj(data.project) && data.project.shareId) || ''), parsed.name) : null, t = twin && await share.known(fileName || 'The file', null, twin.name);
      if (twin && !t) return null;
      // a project that is here already is not the same one twice: what comes in becomes a project of its own
      const own = opts.own || !!have || t === 'own', ident = share ? share.identity(data, own) : null;
      const rec = await importParsed(parsed, fileName, ident, opts.keepName || !!(ident && !own && isObj(data.project) && data.project.shareId));
      if (rec && isObj(data.underlay) && PID.Underlay && PID.Underlay.setProjectData) { try { await PID.Underlay.setProjectData(rec.id, data.underlay); } catch (e) { /* the drawing is there */ } }
      return rec;
    } catch (e) {
      console.error('[PID.Export] import failed:', e);
      toast('The project could not be imported.', 'error');
      return null;
    }
  }

  async function importParsed(p, fileName, ident, keepName) {
    const S = PID.Store, P = PID.Projects;
    const canStore = S && S.backend && typeof S.putProject === 'function' && P && typeof P.open === 'function';
    if (!canStore) {
      const d = doc();
      if (!d) return null;
      const ok = await UI.confirm(`Project storage is not available. Replace the current drawing with "${p.name}"?`, { title: 'Import drawing', okLabel: 'Replace drawing', danger: true });
      if (!ok) return null;
      d.load(p.doc, 'import');
      toast(`Loaded "${p.name}" into the current drawing`, 'success');
      return null;
    }
    const t = Date.now();
    let name = p.name;
    if (!keepName && typeof P.uniqueName === 'function') { try { name = await P.uniqueName(p.name); } catch (e) { name = p.name; } }
    let thumb = '';
    if (PID.History && typeof PID.History.makeThumb === 'function') { try { thumb = await PID.History.makeThumb(p.doc); } catch (e) { thumb = ''; } }
    const id = PID.uid('prj');
    const rec = await S.putProject({ id, name, description: p.description, createdAt: p.createdAt || t, updatedAt: t, thumb, doc: p.doc, share: ident ? ident.share : null });
    if (rec && ident && ident.states.length) await PID.Share.remember(id, ident.states);
    if (!rec) { toast('The project could not be stored (browser storage error).', 'error'); return null; }
    let nv = 0;
    for (const v of p.versions) {
      // eslint-disable-next-line no-await-in-loop
      if (await S.putVersion(Object.assign({}, v, { projectId: id }))) nv++;
    }
    let na = 0;
    if (p.activity.length && typeof S.updateActivity === 'function') {
      const max = (S.limits && S.limits.activityPerProject) || 5000;
      const list = p.activity.slice().sort((a, b) => (+b.time || 0) - (+a.time || 0)).slice(0, max);
      for (let i = 0; i < list.length; i += 25) {
        // eslint-disable-next-line no-await-in-loop
        const done = await Promise.all(list.slice(i, i + 25).map(r => S.updateActivity({
          id: PID.uid('a'), projectId: id, time: timeOf(r.time) || t, kind: String(r.kind), text: String(r.text || ''), data: isObj(r.data) ? r.data : {},
        }).catch(() => null)));
        na += done.filter(Boolean).length;
      }
    }
    await P.open(id, { baseLabel: 'Imported project', log: false });
    await logActivity('import', fileName ? `Imported from "${fileName}"` : 'Imported a project file', { file: fileName || null, versions: nv, activity: na });
    const extra = [nv ? plural(nv, 'version') : '', na ? plural(na, 'log entry', 'log entries') : ''].filter(Boolean).join(' and ');
    toast(`Imported "${name}"${extra ? ` with ${extra}` : ''}`, 'success', { timeout: 4000 });
    if (p.dropped) toast(`${plural(p.dropped, 'damaged item')} could not be imported.`, 'warn', { timeout: 6000 });
    if (p.warning) toast(p.warning, 'warn', { timeout: 7000 });
    if (nv < p.versions.length) toast(`${plural(p.versions.length - nv, 'saved version')} of "${name}" could not be stored: this browser has no room left.`, 'warn', { timeout: 0 });
    return rec;
  }

  /* ================================================================================================================
   * Reports — data
   * ============================================================================================================== */

  // ISA-5.1 identification letters
  const ISA_FIRST = {
    A: 'Analysis', B: 'Burner / Combustion', C: 'Conductivity', D: 'Density', E: 'Voltage', F: 'Flow', G: 'Gauging',
    H: 'Hand', I: 'Current', J: 'Power', K: 'Time', L: 'Level', M: 'Moisture', N: 'User-defined', O: 'User-defined',
    P: 'Pressure', Q: 'Quantity', R: 'Radiation', S: 'Speed', T: 'Temperature', U: 'Multivariable', V: 'Vibration',
    W: 'Weight', X: 'Unclassified', Y: 'Event / State', Z: 'Position',
  };
  const ISA_MODIFIER = { D: 'Differential', F: 'Ratio', J: 'Scanning', K: 'Rate-of-change', Q: 'Totalizing', S: 'Safety' };
  // succeeding letters: [noun (last letter), adjective (followed by more letters)]
  const ISA_FUNC = {
    A: ['Alarm', 'Alarm'], B: ['User-defined', 'User-defined'], C: ['Controller', 'Controlling'], E: ['Element', 'Element'],
    G: ['Gauge', 'Gauge'], I: ['Indicator', 'Indicating'], K: ['Control Station', 'Control Station'], L: ['Light', 'Light'],
    N: ['User-defined', 'User-defined'], O: ['Orifice', 'Orifice'], P: ['Test Point', 'Test Point'], Q: ['Totalizer', 'Totalizing'],
    R: ['Recorder', 'Recording'], S: ['Switch', 'Switch'], T: ['Transmitter', 'Transmitting'], U: ['Multifunction', 'Multifunction'],
    V: ['Valve', 'Valve'], W: ['Well', 'Well'], X: ['Unclassified', 'Unclassified'], Y: ['Relay', 'Relay'], Z: ['Actuator', 'Actuator'],
  };
  const ISA_LEVEL = { H: 'High', L: 'Low', M: 'Middle' };
  const ISA_SPECIAL = { TW: 'Thermowell', ZSO: 'Position Switch Open', ZSC: 'Position Switch Closed', HS: 'Hand Switch', LG: 'Level Gauge' };

  /** Plain-language meaning of ISA function letters: 'FIC' -> 'Flow Indicating Controller'. */
  function describeFunction(fn) {
    const s = String(fn || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!s) return '';
    if (ISA_SPECIAL[s]) return ISA_SPECIAL[s];
    const variable = ISA_FIRST[s[0]] || s[0];
    const words = [];
    let i = 1;
    if (s.length > 2 && 'DFJKQ'.indexOf(s[1]) >= 0) i = 2;
    else if (s[1] === 'S' && (s[2] === 'V' || s[2] === 'E')) i = 2; // PSV, PSE: safety
    const mod = i === 2 ? s[1] : '';
    if (mod === 'D') words.push('Differential', variable);
    else if (mod) words.push(variable, ISA_MODIFIER[mod]);
    else words.push(variable);
    const rest = s.slice(i);
    let levels = false; // H/L/M directly after an alarm or switch are levels (LAHH = Level Alarm High High)
    for (let k = 0; k < rest.length; k++) {
      const ch = rest[k];
      if (levels && ISA_LEVEL[ch]) { words.push(ISA_LEVEL[ch]); continue; }
      const w = ISA_FUNC[ch];
      if (!w) { words.push(ch); levels = false; continue; }
      const tail = rest.slice(k + 1);
      const noun = !tail || ((ch === 'A' || ch === 'S') && /^[HLM]+$/.test(tail));
      let word = noun ? w[0] : w[1];
      if (ch === 'C' && tail[0] === 'V') word = 'Control'; // FCV = Flow Control Valve
      words.push(word);
      levels = ch === 'A' || ch === 'S';
    }
    return words.join(' ');
  }

  const VALVE_CATEGORIES = ['Valves', 'Actuated Valves', 'Relief & Regulators'];
  const PROCESS_GROUP = k => PID.LineTypes.get(k).group !== 'signal';

  const asText = v => (v === null || v === undefined ? '' : (typeof v === 'boolean' ? (v ? 'Yes' : '') : String(v).trim()));
  /** Display text of a field value: select -> option label, checkbox -> Yes. */
  function fieldText(field, value) {
    if (value === null || value === undefined || value === '') return '';
    if (field && field.type === 'select') {
      const o = UI.normOptions(field.options).find(x => String(x.value) === String(value));
      return o ? String(o.label) : String(value);
    }
    if (field && field.type === 'checkbox') return value ? 'Yes' : '';
    return asText(value);
  }
  /** First field / prop whose key (or label) matches; returns display text ('' when absent). */
  function propText(item, def, keyRe, labelRe) {
    const props = item.props || {};
    const fields = Array.isArray(def.fields) ? def.fields : [];
    const fld = fields.find(x => keyRe.test(x.key)) || (labelRe ? fields.find(x => labelRe.test(String(x.label || ''))) : null);
    if (fld) { const t = fieldText(fld, props[fld.key]); if (t) return t; }
    for (const k in props) if (keyRe.test(k)) { const t = asText(props[k]); if (t) return t; }
    return '';
  }
  function hasField(def, keyRe) { return (def.fields || []).some(x => keyRe.test(x.key)) || false; }

  /** Short readable name of a component for "from / to / connected to" cells. */
  function itemLabel(d, id) {
    const it = id && d.get(id);
    if (!it) return '';
    if (it.type !== 'component') return it.lineNo || '';
    const def = d.symbolDef(it);
    if (it.tag) return it.tag;
    // off-page connectors: 'SOLVENT FROM UNIT 1'
    const stream = asText((it.props || {}).stream), ref = asText((it.props || {}).ref);
    if (stream || ref) return [stream, ref].filter(Boolean).join(' ');
    const txt = propText(it, def, /^(label|text|title|line1|destination|source|service|name)$/i);
    return txt || it.desc || def.name || '';
  }

  function equipmentRows(d) {
    return d.components().filter(it => d.symbolDef(it).equipment).map(it => {
      const def = d.symbolDef(it);
      return {
        _id: it.id,
        tag: it.tag,
        desc: it.desc,
        type: def.name,
        service: propText(it, def, /^(service|duty)$/i, /service|duty/i),
        pressure: propText(it, def, /^(designpressure|design_pressure|dp|pdesign|pressure)$/i, /design\s*press|pressure/i),
        temp: propText(it, def, /^(designtemp|designtemperature|design_temp|dt|tdesign|temp|temperature)$/i, /design\s*temp|temperature/i),
        material: [propText(it, def, /^(material|moc|mat|materialofconstruction)$/i, /material|m\.?o\.?c/i), (it.props || {}).lining && !/^none$/i.test(it.props.lining) ? it.props.lining : ''].filter(Boolean).join(' + '),
      };
    });
  }

  /** Line list rows. Pipe pieces joined end to end through in-line items (valves, fittings, in-line meters) form one
   *  physical line: a run whose pieces carry at most one line number is listed once (from / to = the ends of the run,
   *  length = sum, unnamed pieces take the run's number). opts.pieces lists every pipe piece separately. */
  function lineRows(d, opts = {}) {
    const rows = pieceRows(d, opts);
    if (opts.pieces) return rows;
    const byId = new Map(rows.map(r => [r._id, r]));
    const pipes = d.pipes().filter(p => byId.has(p.id));
    // union-find over pipes linked by a two-port in-line component
    const parent = new Map(pipes.map(p => [p.id, p.id]));
    const find = id => { while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); } return id; };
    const joints = new Set();
    for (const it of d.components()) {
      const def = d.symbolDef(it);
      if (!def || !def.inline || !def.ports || def.ports.length < 2) continue;
      const at = port => pipes.filter(p => (p.from && p.from.item === it.id && p.from.port === port) || (p.to && p.to.item === it.id && p.to.port === port));
      const a = at(def.ports[0].id), b = at(def.ports[1].id);
      if (a.length !== 1 || b.length !== 1 || a[0].id === b[0].id) continue;
      parent.set(find(a[0].id), find(b[0].id));
      joints.add(it.id);
    }
    const groups = new Map();
    for (const p of pipes) { const k = find(p.id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
    const out = [];
    for (const run of groups.values()) {
      const nos = Array.from(new Set(run.map(p => String(p.lineNo || '').trim()).filter(Boolean)));
      if (run.length === 1 || nos.length > 1) { run.forEach(p => out.push(byId.get(p.id))); continue; }
      const rs = run.map(p => byId.get(p.id));
      const first = key => (rs.find(r => r[key]) || {})[key] || '';
      const outerFrom = run.find(p => !(p.from && joints.has(p.from.item)));
      const outerTo = run.find(p => !(p.to && joints.has(p.to.item)));
      out.push(Object.assign({}, byId.get((outerFrom || run[0]).id), {
        lineNo: nos[0] || '',
        size: first('size'), spec: first('spec'), fluid: first('fluid'), insulation: first('insulation'),
        from: outerFrom && outerFrom.from ? itemLabel(d, outerFrom.from.item) : '',
        to: outerTo && outerTo.to ? itemLabel(d, outerTo.to.item) : '',
        length: rs.reduce((s, r) => s + (+r.length || 0), 0),
        pieces: run.length,
      }));
    }
    return out;
  }

  function pieceRows(d, opts = {}) {
    return d.pipes().filter(p => opts.signals || PROCESS_GROUP(p.lineType)).map(p => {
      const props = p.props || {};
      const len = PID.Geom.polylineLength(p.points || []);
      return {
        _id: p.id,
        lineNo: p.lineNo,
        type: PID.LineTypes.get(p.lineType).name,
        size: asText(props.size),
        spec: asText(props.spec),
        fluid: asText(props.fluid),
        insulation: asText(props.insulation),
        from: p.from ? itemLabel(d, p.from.item) : '',
        to: p.to ? itemLabel(d, p.to.item) : '',
        length: Math.round(len / MM),
      };
    });
  }

  function connectedLabels(d, it) {
    const out = [];
    for (const p of d.connectedPipes(it.id)) {
      for (const end of [p.from, p.to]) {
        if (!end || end.item === it.id) continue;
        const l = itemLabel(d, end.item);
        if (l && out.indexOf(l) < 0) out.push(l);
      }
    }
    return out.join(', ');
  }

  /** Meaning of function letters, worded like the Properties panel when it is loaded (same text in both places). */
  function functionMeaning(fn) {
    const P = PID.Properties;
    if (P && typeof P.isaMeaning === 'function') {
      let t = '';
      try { t = String(P.isaMeaning(fn) || ''); } catch (e) { t = ''; }
      if (t && t.indexOf('?') < 0) return t;
    }
    return describeFunction(fn);
  }

  function instrumentRows(d) {
    return d.components().filter(it => d.symbolDef(it).instrument).map(it => {
      const def = d.symbolDef(it);
      const props = it.props || {};
      const fn = asText(props.fn);
      return {
        _id: it.id,
        tag: it.tag,
        fn: functionMeaning(fn) || def.name,
        loop: asText(props.loop),
        location: propText(it, def, /^(loc|location|mount|mounting)$/i, /location|mounting/i),
        connected: connectedLabels(d, it),
      };
    });
  }

  function isValve(def) {
    return VALVE_CATEGORIES.indexOf(def.category) >= 0 || /^valve\./i.test(def.id);
  }

  function valveRows(d) {
    return d.components().filter(it => isValve(d.symbolDef(it))).map(it => {
      const def = d.symbolDef(it);
      const props = it.props || {};
      let size = propText(it, def, /^(size|dn|nps|nominalsize|linesize)$/i, /^(nominal\s*)?size/i);
      if (!size) {
        const pipe = d.connectedPipes(it.id).find(p => p.props && asText(p.props.size));
        if (pipe) size = asText(pipe.props.size);
        else if (PID.ValveData) size = PID.ValveData.sizeOf(d, it).text;   // size of the nozzle it sits on
      }
      let pos = '';
      const posText = propText(it, def, /^(position|normalposition|state|normally)$/i, /normal(ly)?\s*(position|open|closed)?/i);
      if (/^(nc|closed|normally closed)$/i.test(posText)) pos = 'NC';
      else if (/^(no|open|normally open)$/i.test(posText)) pos = 'NO';
      else if (props.nc === true || props.normallyClosed === true) pos = 'NC';
      else if (props.no === true || props.normallyOpen === true) pos = 'NO';
      else if (hasField(def, /^(nc|normallyclosed)$/i)) pos = 'NO';
      else if (posText) pos = posText;
      const actuator = propText(it, def, /^(actuator|operator|actuation|drive|act)$/i, /actuat|operator/i) ||
        (def.category === 'Actuated Valves' ? def.name.replace(/\s*(control\s*)?valve$/i, '').trim() || 'Actuated' : '');
      let fail = propText(it, def, /^(fail|failposition|failpos|failure|fails)$/i, /fail/i);
      if (/^(none|n\/?a|-+|—)$/i.test(fail)) fail = '';
      return {
        _id: it.id,
        tag: it.tag,
        type: def.name,
        size,
        position: pos,
        actuator: [actuator, fail].filter(Boolean).join(' · '),
        details: PID.ValveData && PID.ValveData.isBall(def) ? PID.ValveData.summary(it) : '',
      };
    });
  }

  const REPORTS = [
    {
      id: 'equipment', label: 'Equipment List', short: 'Equipment', noun: ['item', 'items'],
      empty: 'No equipment on this drawing yet. Pumps, vessels, exchangers and other equipment are listed here.',
      columns: [
        { key: 'tag', label: 'Tag', mono: true }, { key: 'desc', label: 'Description', wide: true }, { key: 'type', label: 'Type' },
        { key: 'service', label: 'Service' }, { key: 'pressure', label: 'Design pressure' }, { key: 'temp', label: 'Design temp.' },
        { key: 'material', label: 'MOC' },
      ],
      rows: d => equipmentRows(d),
    },
    {
      id: 'lines', label: 'Line List', short: 'Lines', noun: ['line', 'lines'],
      empty: 'No process lines on this drawing yet.',
      columns: [
        { key: 'lineNo', label: 'Line no.', mono: true }, { key: 'type', label: 'Type' }, { key: 'size', label: 'Size' },
        { key: 'spec', label: 'Spec' }, { key: 'fluid', label: 'Fluid' }, { key: 'insulation', label: 'Insulation' },
        { key: 'from', label: 'From', mono: true }, { key: 'to', label: 'To', mono: true }, { key: 'length', label: 'Length (mm)', num: true },
      ],
      rows: (d, o) => lineRows(d, o),
    },
    {
      id: 'instruments', label: 'Instrument Index', short: 'Instruments', noun: ['instrument', 'instruments'],
      empty: 'No instruments on this drawing yet.',
      columns: [
        { key: 'tag', label: 'Tag', mono: true }, { key: 'fn', label: 'Function', wide: true }, { key: 'loop', label: 'Loop', mono: true },
        { key: 'location', label: 'Location' }, { key: 'connected', label: 'Connected to', mono: true },
      ],
      rows: d => instrumentRows(d),
    },
    {
      id: 'valves', label: 'Valve List', short: 'Valves', noun: ['valve', 'valves'],
      empty: 'No valves on this drawing yet.',
      columns: [
        { key: 'tag', label: 'Tag', mono: true }, { key: 'type', label: 'Type', wide: true }, { key: 'size', label: 'Size' },
        { key: 'position', label: 'NC / NO' }, { key: 'actuator', label: 'Actuator / fail position' },
        { key: 'details', label: 'Specification', wide: true },
      ],
      rows: d => valveRows(d),
    },
  ];
  const reportById = id => REPORTS.find(r => r.id === id) || null;

  const collator = typeof Intl !== 'undefined' && Intl.Collator ? new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }) : null;
  function compareCells(a, b, num) {
    const ea = a === '' || a === null || a === undefined, eb = b === '' || b === null || b === undefined;
    if (ea || eb) return ea === eb ? 0 : (ea ? 1 : -1);
    if (num) return (+a) - (+b);
    return collator ? collator.compare(String(a), String(b)) : String(a).localeCompare(String(b));
  }
  function sortRows(rows, report, sort) {
    const col = report.columns.find(c => c.key === (sort && sort.key)) || report.columns[0];
    const dir = sort && sort.dir === -1 ? -1 : 1;
    return rows.slice().sort((x, y) => {
      const c = compareCells(x[col.key], y[col.key], col.num);
      if (c && (x[col.key] === '' || y[col.key] === '')) return c; // empty cells stay at the bottom
      return c * dir || compareCells(x[report.columns[0].key], y[report.columns[0].key]);
    });
  }

  /** {equipment, lines, instruments, valves}: arrays of row objects ({_id, <column keys>}) for a doc / docJSON. */
  function reportData(src, opts = {}) {
    const d = src instanceof PID.Doc ? src : (src ? new PID.Doc(src, { silent: true }) : doc());
    const out = {};
    if (!d) return out;
    for (const r of REPORTS) {
      let rows = [];
      try { rows = r.rows(d, opts); } catch (e) { console.error(`[PID.Export] ${r.label} failed:`, e); }
      out[r.id] = sortRows(rows, r, { key: r.columns[0].key, dir: 1 });
    }
    return out;
  }

  const cellText = v => (v === null || v === undefined ? '' : String(v));
  function toDelimited(report, rows, sep) {
    const q = v => {
      let s = cellText(v);
      if (sep === '\t') return s.replace(/[\t\r\n]+/g, ' ');
      if (/^[=@]/.test(s)) s = "'" + s; // never let a spreadsheet evaluate a cell as a formula
      return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [report.columns.map(c => q(c.label)).join(sep)];
    rows.forEach(r => lines.push(report.columns.map(c => q(r[c.key])).join(sep)));
    return lines.join('\r\n');
  }
  /** CSV / TSV text of one report ({id} or id) for the current document; rows default to the sorted report rows. */
  function toCSV(reportOrId, rows) {
    const r = typeof reportOrId === 'string' ? reportById(reportOrId) : reportOrId;
    if (!r) return '';
    return toDelimited(r, rows || reportData()[r.id] || [], ',');
  }
  function toTSV(reportOrId, rows) {
    const r = typeof reportOrId === 'string' ? reportById(reportOrId) : reportOrId;
    if (!r) return '';
    return toDelimited(r, rows || reportData()[r.id] || [], '\t');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext !== false) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall back below */ }
    const ta = UI.el('textarea', { style: 'position:fixed;left:-9999px;top:0;opacity:0', 'aria-hidden': 'true' });
    ta.value = text;
    const prev = document.activeElement;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (prev && typeof prev.focus === 'function') { try { prev.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    return ok;
  }

  /** Select an item on the sheet and bring it into view. */
  function revealItem(id) {
    const ed = PID.Editor;
    if (!ed || !id) return false;
    try {
      if (typeof ed.select === 'function') ed.select([id]);
      if (C.isEnabled('view.zoomSelection')) C.run('view.zoomSelection');
      else if (typeof ed.zoomToItems === 'function') ed.zoomToItems([id]);
      PID.bus.emit('panel:show', 'props');
      return true;
    } catch (e) {
      console.error('[PID.Export] could not show the item:', e);
      return false;
    }
  }

  /* ================================================================================================================
   * Reports — dialog
   * ============================================================================================================== */

  function reportState() {
    if (!state.reports) {
      const p = prefs.get(PREFS.reports, { tab: 'equipment', signals: false, sort: {} });
      state.reports = { tab: reportById(p.tab) ? p.tab : 'equipment', signals: !!p.signals, sort: isObj(p.sort) ? p.sort : {}, query: '', scroll: {} };
    }
    return state.reports;
  }
  function saveReportState() {
    const s = reportState();
    prefs.set(PREFS.reports, { tab: s.tab, signals: s.signals, sort: s.sort });
  }

  function reports(tab) {
    const d = doc();
    if (!d) return null;
    if (document.querySelector('.modal-reports')) return null;
    const st = reportState();
    if (typeof tab === 'string' && reportById(tab)) st.tab = tab;
    const canReveal = !!(PID.Editor && typeof PID.Editor.select === 'function');
    let data = {};
    const compute = () => {
      data = {};
      for (const r of REPORTS) {
        try { data[r.id] = r.rows(d, { signals: st.signals }); } catch (e) { console.error(`[PID.Export] ${r.label} failed:`, e); data[r.id] = []; }
      }
    };
    compute();

    const tabsBar = UI.el('div', { class: 'tabs rpt-tabs', role: 'tablist', 'aria-label': 'Reports' });
    const tabBtns = REPORTS.map(r => {
      const b = UI.el('button', { type: 'button', class: 'tab', role: 'tab', dataset: { rep: r.id } },
        UI.el('span', null, r.label), UI.el('span', { class: 'badge' }, '0'));
      b.addEventListener('click', () => { remember(); st.tab = r.id; render(true); });
      tabsBar.appendChild(b);
      return b;
    });
    tabsBar.addEventListener('keydown', e => {
      const i = REPORTS.findIndex(r => r.id === st.tab);
      let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % REPORTS.length;
      else if (e.key === 'ArrowLeft') j = (i - 1 + REPORTS.length) % REPORTS.length;
      if (j === null) return;
      e.preventDefault();
      remember();
      st.tab = REPORTS[j].id;
      render(true);
      tabBtns[j].focus();
    });

    const search = UI.el('input', { type: 'search', class: 'input input-sm', placeholder: 'Filter…', 'aria-label': 'Filter rows', spellcheck: 'false', value: st.query });
    search.addEventListener('input', () => { st.query = search.value; render(); });
    search.addEventListener('keydown', e => { if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; st.query = ''; render(); } });
    const signals = UI.el('input', { type: 'checkbox', class: 'checkbox', checked: st.signals });
    signals.addEventListener('change', () => { st.signals = signals.checked; saveReportState(); compute(); render(); });
    const signalsLabel = UI.el('label', { class: 'checkbox-label rpt-signals small' }, signals, UI.el('span', null, 'Include signal lines'));
    const copyBtn = UI.el('button', { type: 'button', class: 'btn btn-sm', title: 'Copy the table (tab-separated, pastes into spreadsheets)' },
      UI.el('span', { class: 'btn-icon', html: UI.icon('copy', 14) }), 'Copy');
    const csvBtn = UI.el('button', { type: 'button', class: 'btn btn-sm', title: 'Download the table as a CSV file' },
      UI.el('span', { class: 'btn-icon', html: UI.icon('download', 14) }), 'Download CSV');
    const tools = UI.el('div', { class: 'rpt-tools' },
      UI.el('div', { class: 'input-affix rpt-search' }, svgNode('search', 14), search),
      signalsLabel, UI.el('span', { class: 'spacer' }), copyBtn, csvBtn);
    const scroller = UI.el('div', { class: 'rpt-scroll' });
    const status = UI.el('div', { class: 'rpt-status' });
    const body = UI.el('div', { class: 'rpt' }, UI.el('div', { class: 'rpt-head' }, tabsBar, tools), scroller, status);

    let shown = [];
    const current = () => reportById(st.tab);
    function visibleRows() {
      const r = current();
      const q = st.query.trim().toLowerCase();
      let rows = data[r.id] || [];
      if (q) rows = rows.filter(row => r.columns.some(c => cellText(row[c.key]).toLowerCase().indexOf(q) >= 0));
      return sortRows(rows, r, st.sort[r.id]);
    }
    function remember() { st.scroll[st.tab] = scroller.scrollTop; }

    function render(tabChanged) {
      const r = current();
      tabBtns.forEach((b, i) => {
        const on = REPORTS[i].id === r.id;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
        b.querySelector('.badge').textContent = String((data[REPORTS[i].id] || []).length);
      });
      signalsLabel.hidden = r.id !== 'lines';
      shown = visibleRows();
      const total = (data[r.id] || []).length;
      scroller.textContent = '';
      if (!total || !shown.length) {
        scroller.appendChild(UI.el('div', { class: 'empty-state rpt-empty' },
          UI.el('span', { html: UI.icon(total ? 'search' : 'table', 28) }),
          UI.el('div', { class: 'empty-title' }, total ? 'No matching rows' : `No ${r.noun[1]}`),
          UI.el('div', null, total ? 'Clear the filter to see every row.' : r.empty)));
      } else {
        scroller.appendChild(buildTable(r, shown));
      }
      copyBtn.disabled = csvBtn.disabled = !shown.length;
      status.textContent = '';
      status.appendChild(UI.el('span', null, shown.length === total ? plural(total, r.noun[0], r.noun[1]) : `${shown.length} of ${plural(total, r.noun[0], r.noun[1])}`));
      if (shown.length && canReveal) status.appendChild(UI.el('span', { class: 'rpt-hint' }, 'Click a row to show it on the sheet'));
      if (tabChanged) scroller.scrollTop = st.scroll[r.id] || 0;
      saveReportState();
    }

    function buildTable(r, rows) {
      const sort = st.sort[r.id] || { key: r.columns[0].key, dir: 1 };
      const table = UI.el('table', { class: 'rpt-table' });
      const colgroup = UI.el('colgroup');
      r.columns.forEach(c => colgroup.appendChild(UI.el('col', { class: c.wide ? 'wide' : null })));
      table.appendChild(colgroup);
      const htr = UI.el('tr');
      r.columns.forEach(c => {
        const active = sort.key === c.key;
        const th = UI.el('th', { scope: 'col', class: [c.num ? 'num' : '', active ? 'sorted' : ''], 'aria-sort': active ? (sort.dir === -1 ? 'descending' : 'ascending') : 'none' });
        const b = UI.el('button', { type: 'button', class: 'rpt-sort', title: `Sort by ${c.label.toLowerCase()}` },
          UI.el('span', null, c.label), UI.el('span', { class: 'rpt-arrow', html: UI.icon(active && sort.dir === -1 ? 'arrow-down' : 'arrow-up', 11) }));
        b.addEventListener('click', () => {
          const cur = st.sort[r.id] || { key: r.columns[0].key, dir: 1 };
          st.sort[r.id] = { key: c.key, dir: cur.key === c.key ? -cur.dir : 1 };
          render();
        });
        th.appendChild(b);
        htr.appendChild(th);
      });
      table.appendChild(UI.el('thead', null, htr));
      const tbody = UI.el('tbody');
      rows.forEach(row => {
        const tr = UI.el('tr', { dataset: { id: row._id }, tabindex: canReveal ? '0' : null, class: canReveal ? 'clickable' : null });
        r.columns.forEach(c => {
          const v = cellText(row[c.key]);
          tr.appendChild(UI.el('td', { class: [c.num ? 'num' : '', c.mono ? 'mono' : '', v ? '' : 'empty'], title: v.length > 28 ? v : null }, v || '—'));
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      return table;
    }

    scroller.addEventListener('click', e => {
      const tr = e.target.closest('tr[data-id]');
      if (tr && canReveal) openItem(tr.dataset.id);
    });
    scroller.addEventListener('keydown', e => {
      const tr = e.target.closest && e.target.closest('tr[data-id]');
      if (!tr) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (canReveal) openItem(tr.dataset.id); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = e.key === 'ArrowDown' ? tr.nextElementSibling : tr.previousElementSibling;
        if (next) next.focus();
      }
    });

    copyBtn.addEventListener('click', async () => {
      const r = current();
      const ok = await copyText(toDelimited(r, shown, '\t'));
      toast(ok ? `Copied ${plural(shown.length, 'row')} of the ${r.label.toLowerCase()}` : 'The browser did not allow copying to the clipboard.', ok ? 'success' : 'error');
    });
    csvBtn.addEventListener('click', () => {
      const r = current();
      const name = `${fileBase()} - ${r.label}.csv`;
      UI.download(name, '﻿' + toDelimited(r, shown, ','), 'text/csv');
      logActivity('export', `Exported the ${r.label.toLowerCase()} (CSV, ${plural(shown.length, 'row')})`, { format: 'csv', report: r.id, file: name });
      toast(`Downloaded ${name}`, 'success');
    });

    let modal = null;
    function openItem(id) {
      remember();
      if (modal) modal.close('reveal');
      setTimeout(() => revealItem(id), 0);
    }

    modal = UI.modal({
      title: 'Reports', body, width: 1080, className: 'modal-reports',
      buttons: [{ label: 'Close', primary: true }],
      onClose: () => { remember(); saveReportState(); },
    });
    render(true);
    // focus the filter so the user can type straight away (arrow keys on the tabs still switch reports)
    setTimeout(() => { try { search.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 30);
    return modal;
  }

  function svgNode(name, size) {
    const t = document.createElement('template');
    t.innerHTML = UI.icon(name, size);
    return t.content.firstChild;
  }

  /* ================================================================================================================
   * Commands & init
   * ============================================================================================================== */

  function registerCommands() {
    C.register('file.exportSVG', { label: 'Export SVG drawing', icon: 'image', group: 'file', shortcut: 'Ctrl+Shift+E', enabled: hasDoc, run: () => exportSVG() });
    C.register('file.exportPNG', { label: 'Export PNG image…', icon: 'image', group: 'file', enabled: hasDoc, run: a => exportPNG(a) });
    C.register('file.exportJSON', { label: 'Export project file…', icon: 'file-text', group: 'file', shortcut: 'Ctrl+E', enabled: hasDoc, run: a => exportProject(a) });
    C.register('file.importJSON', { label: 'Import project…', icon: 'upload', group: 'file', run: a => importProject(a, { ask: true }) });
    C.register('file.print', { label: 'Print / Save as PDF…', icon: 'printer', group: 'file', shortcut: 'Ctrl+P', enabled: hasDoc, run: () => print() });
    C.register('file.reports', { label: 'Reports…', icon: 'table', group: 'file', enabled: hasDoc, run: a => reports(isObj(a) ? a.tab : a) });
  }

  function init() {
    if (state.inited) return Export;
    state.inited = true;
    registerCommands();
    return Export;
  }

  const Export = {
    FORMAT, FORMAT_VERSION,
    init,
    svgString, buildSVG, exportSVG,
    exportPNG, pngBlob,
    print, printHTML,
    exportProject, importProject, parseImport,
    reports, reportData, describeFunction, toCSV, toTSV,
    REPORTS,
  };
  PID.Export = Export;
})(window.PID);
