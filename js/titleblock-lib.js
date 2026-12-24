/* P&ID Designer — titleblock-lib.js: PID.TitleBlockLib (title block and border templates, no DOM; ROADMAP B2)
 * A template is plain data in millimetres on paper. The one a sheet uses is stored whole in sheet.tbTemplate, so that a
 * drawing looks the same on every computer; without it the sheet has the standard title block of sheet.js.
 *   {v, id, name, width, full, rows: [{h, cells: [{w, span, text, caption, image, size, bold, align, upper, wrap}]}],
 *    rev: {place: 'above'|'left'|'none', rows, h, cols: [{key, caption, w}]},
 *    border: {margins: null|[left, top, right, bottom], line, centring}, fields: [{key, label}]}
 * Cell widths are weights within their row. A cell at the left or right end can span rows down (span), e.g. for a logo.
 * Text holds {field} placeholders and can have several lines; the lines after the first are smaller.
 */
(function (PID) {
  'use strict';

  const FIELDS = [['company', 'Company'], ['client', 'Client'], ['project', 'Project'], ['title', 'Title'], ['subtitle', 'Subtitle'],
    ['drawingNo', 'Drawing no.'], ['sheetNo', 'Sheet'], ['rev', 'Revision'], ['date', 'Date'], ['scale', 'Scale'],
    ['drawnBy', 'Drawn by'], ['checkedBy', 'Checked by'], ['approvedBy', 'Approved by']];
  /** Filled in from the sheet itself. */
  const AUTO = [['size', 'Sheet size'], ['revDescription', 'Text of the last revision'], ['revDate', 'Date of the last revision']];
  const REV_KEYS = { rev: 'REV', date: 'DATE', description: 'DESCRIPTION', by: 'BY', checked: 'CHK', approved: 'APPR' };
  const REV_COLS = [['rev', 8], ['date', 15], ['description', 44], ['by', 11], ['checked', 11], ['approved', 11]];
  const MAX = { rows: 20, cells: 12, text: 400, image: 300000, fields: 20 };
  const IMAGE = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
  const RESERVED = new Set(FIELDS.concat(AUTO).map(f => f[0].toLowerCase()).concat(['constructor', 'prototype', 'tostring', 'valueof', 'hasownproperty']));

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v, n) => (v === undefined || v === null || typeof v === 'object' ? '' : String(v)).slice(0, n);
  const num = (v, d, a, b) => { const n = v === '' || v === null || typeof v === 'boolean' || typeof v === 'object' ? NaN : +v; return Math.min(b, Math.max(a, isFinite(n) ? n : d)); };
  const round = v => Math.round(v * 100) / 100;
  const copy = v => JSON.parse(JSON.stringify(v));

  const cellOf = c => ({
    w: round(num(c.w, 1, 0.01, 10000)), span: Math.round(num(c.span, 1, 1, MAX.rows)), text: str(c.text, MAX.text), caption: str(c.caption, 60),
    image: typeof c.image === 'string' && c.image.length <= MAX.image && IMAGE.test(c.image) ? c.image : '', size: round(num(c.size, 2.5, 1, 20)),
    bold: !!c.bold, align: ['left', 'center', 'right'].includes(c.align) ? c.align : 'left', upper: !!c.upper, wrap: !!c.wrap,
  });

  /** Spans that can be drawn: at an end of the row, not past the last row nor past a cell above that ends earlier, and
   *  with one cell between them that is a single row high. */
  function fixSpans(rows) {
    let left = [], right = []; // last row of each cell that reaches down into this row
    rows.forEach((row, r) => {
      left = left.filter(e => e > r); right = right.filter(e => e > r);
      const n = row.cells.length;
      row.cells.forEach((c, i) => {
        const side = i === 0 ? left : i === n - 1 ? right : null;
        if (!side || n < 2 || (n === 2 && i === 1 && row.cells[0].span > 1)) { c.span = 1; return; }
        c.span = Math.min(c.span, Math.min(rows.length, ...side) - r);
        if (c.span > 1) side.push(r + c.span);
      });
    });
    return rows;
  }

  /** A clean template from anything (a file, an older drawing), or null when there is nothing to draw. */
  function normalize(t) {
    if (!isObj(t) || !Array.isArray(t.rows)) return null;
    const rows = t.rows.filter(isObj).slice(0, MAX.rows).map(r => ({
      h: round(num(r.h, 8, 3, 100)), cells: (Array.isArray(r.cells) ? r.cells : []).filter(isObj).slice(0, MAX.cells).map(cellOf),
    })).filter(r => r.cells.length);
    if (!rows.length) return null;
    const rev = isObj(t.rev) ? t.rev : {}, b = isObj(t.border) ? t.border : {}, seen = new Set();
    let cols = (Array.isArray(rev.cols) ? rev.cols : []).filter(c => isObj(c) && Object.prototype.hasOwnProperty.call(REV_KEYS, c.key) && !seen.has(c.key) && seen.add(c.key));
    if (!cols.length) cols = REV_COLS.map(([key, w]) => ({ key, w }));
    const keys = new Set();
    return {
      v: 1, id: str(t.id, 60), name: str(t.name, 80).trim() || 'Title block', width: round(num(t.width, 180, 60, 600)), full: !!t.full, rows: fixSpans(rows),
      rev: {
        place: ['above', 'left', 'none'].includes(rev.place) ? rev.place : 'above', rows: Math.round(num(rev.rows, 3, 1, 30)), h: round(num(rev.h, 5, 3, 15)),
        cols: cols.map(c => ({ key: c.key, caption: str(c.caption === undefined ? REV_KEYS[c.key] : c.caption, 40), w: round(num(c.w, 10, 0.01, 10000)) })),
      },
      border: {
        margins: Array.isArray(b.margins) && b.margins.length === 4 ? b.margins.map(m => round(num(m, 10, 5, 50))) : null,
        line: round(num(b.line, 0.4, 0.1, 2)), centring: b.centring !== false,
      },
      fields: (Array.isArray(t.fields) ? t.fields : []).filter(f => isObj(f) && isKey(f.key) && !keys.has(f.key) && keys.add(f.key)).slice(0, MAX.fields)
        .map(f => ({ key: f.key, label: str(f.label, 60).trim() || f.key })),
    };
  }
  /** Can this be the key of an own field? */
  const isKey = k => typeof k === 'string' && /^[a-z][a-z0-9]{0,30}$/i.test(k) && !RESERVED.has(k.toLowerCase());
  /** 'Contract no.' -> 'contractNo', not in `taken`. */
  function keyFor(label, taken = []) {
    const words = String(label).normalize('NFD').replace(/[^a-z0-9 ]+/gi, ' ').trim().split(/\s+/).filter(Boolean);
    let base = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w.toLowerCase())).join('').slice(0, 25);
    if (!/^[a-z]/i.test(base)) base = `field${base}`;
    for (let n = 1; ; n++) { const k = n === 1 ? base : base + n; if (isKey(k) && !taken.includes(k)) return k; }
  }

  /** The text of a cell with its placeholders filled in from the sheet. */
  function fill(text, sheet) {
    const tb = (sheet && sheet.titleBlock) || {}, revs = ((sheet && sheet.revisions) || []).filter(isObj), last = revs[revs.length - 1] || {};
    const auto = { size: sheet && sheet.size, revDescription: last.description, revDate: last.date };
    const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? str(o[k], 1000) : '');
    return String(text).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(auto, k) ? own(auto, k) : own(tb, k)));
  }

  /** Where the cells are, for a block `width` mm wide: {w, h, cells: [{r, c, x, y, w, h, cell}]}. */
  function grid(t, width = t.width) {
    const out = [];
    let y = 0, insets = [];
    const height = (r, n) => t.rows.slice(r, r + n).reduce((a, x) => a + x.h, 0);
    t.rows.forEach((row, r) => {
      insets = insets.filter(i => i.end > r);
      const left = insets.reduce((a, i) => a + (i.right ? 0 : i.w), 0), free = width - insets.reduce((a, i) => a + i.w, 0);
      const sum = row.cells.reduce((a, c) => a + c.w, 0);
      let x = left;
      row.cells.forEach((cell, c) => {
        const w = free * cell.w / sum;
        out.push({ r, c, x, y, w, h: height(r, cell.span), cell });
        if (cell.span > 1) insets.push({ end: r + cell.span, w, right: c > 0 });
        x += w;
      });
      y += row.h;
    });
    return { w: width, h: y, cells: out };
  }

  /* ---------------------------------------------- editing (each returns a new, clean template) --------------- */

  const blank = (o) => Object.assign({ w: 1, text: '' }, o);
  function edit(t, fn) { const n = copy(t); fn(n); return normalize(n) || t; }
  const setCell = (t, r, c, patch) => edit(t, n => { if (n.rows[r] && n.rows[r].cells[c]) Object.assign(n.rows[r].cells[c], patch); });
  /** A new cell right of (r, c); the two share its width. */
  const addCell = (t, r, c) => edit(t, n => {
    const cells = n.rows[r].cells;
    if (cells.length >= MAX.cells) return;
    cells[c].w /= 2;
    cells.splice(c + 1, 0, blank({ w: cells[c].w }));
    if (cells[c].span > 1 && c > 0) { cells[c + 1].span = cells[c].span; cells[c].span = 1; }
  });
  /** Removes the cell, or its row when it is the only one. The last cell of a template stays. */
  const removeCell = (t, r, c) => edit(t, n => { if (n.rows[r].cells.length > 1) n.rows[r].cells.splice(c, 1); else if (n.rows.length > 1) n.rows.splice(r, 1); });
  const addRow = (t, r) => edit(t, n => { if (n.rows.length < MAX.rows) n.rows.splice(r + 1, 0, { h: 8, cells: [blank()] }); });
  const moveCell = (t, r, c, by) => edit(t, n => { const l = n.rows[r].cells, j = c + by; if (l[j]) { [l[c], l[j]] = [l[j], l[c]]; l[c].span = l[j].span = 1; } });
  const moveRow = (t, r, by) => edit(t, n => { const l = n.rows, j = r + by; if (l[j]) [l[r], l[j]] = [l[j], l[r]]; });
  /** Moves the line right of cell (r, c) by dx mm (at least 3 mm stay on both sides), or the line under row r by dy mm. */
  function moveLine(t, r, c, dx, width) {
    const g = grid(t, width).cells.filter(x => x.r === r), a = g[c], b = g[c + 1];
    if (!a || !b) return t;
    const d = Math.max(3 - a.w, Math.min(b.w - 3, dx));
    return edit(t, n => n.rows[r].cells.forEach((cell, i) => { cell.w = g[i].w + (i === c ? d : i === c + 1 ? -d : 0); }));
  }
  const moveRowLine = (t, r, dy) => edit(t, n => { n.rows[r].h += dy; });

  /* ---------------------------------------------- templates to start from ------------------------------------ */

  const F = (key, caption, w, o) => Object.assign({ w, text: `{${key}}`, caption }, o);
  const logo = (w, span) => ({ w, span, align: 'center', size: 3.5 }); // empty until a logo is chosen
  const STARTERS = [
    {
      id: 'iso', name: 'ISO style, 180 mm wide', width: 180, border: { margins: [20, 10, 10, 10], line: 0.7 }, rev: { place: 'above', rows: 3, h: 5 },
      rows: [
        { h: 10, cells: [logo(45, 3), F('company', 'LEGAL OWNER', 85, { bold: true, size: 3.5 }), F('client', 'CLIENT', 50)] },
        { h: 10, cells: [F('project', 'PROJECT', 1, { bold: true, upper: true, size: 3 })] },
        { h: 16, cells: [{ w: 1, caption: 'TITLE, SUPPLEMENTARY TITLE', text: '{title}\n{subtitle}', bold: true, upper: true, size: 4 }] },
        { h: 9, cells: [F('drawnBy', 'CREATED BY', 1), F('checkedBy', 'CHECKED BY', 1), F('approvedBy', 'APPROVED BY', 1), F('date', 'DATE OF ISSUE', 1)] },
        { h: 11, cells: [F('drawingNo', 'IDENTIFICATION NUMBER', 85, { bold: true, size: 4 }), F('rev', 'REV.', 20, { bold: true, size: 4, align: 'center' }),
          F('scale', 'SCALE', 25, { align: 'center' }), F('size', 'SIZE', 20, { align: 'center' }), F('sheetNo', 'SHEET', 30, { align: 'center' })] },
      ],
    },
    {
      id: 'contractor', name: 'Client and contractor, with approval note', width: 180, rev: { place: 'above', rows: 5, h: 5 }, fields: [{ key: 'contractor', label: 'Contractor' }, { key: 'contractNo', label: 'Contract no.' }, { key: 'clientDocNo', label: 'Client document no.' }],
      rows: [
        { h: 9, cells: [{ w: 1, text: 'This drawing is the property of {company}. It must not be copied or passed on without written permission.', wrap: true, size: 1.8 }] },
        { h: 16, cells: [logo(40, 1), F('client', 'CLIENT', 100, { bold: true, size: 4, align: 'center' }), logo(40, 1)] },
        { h: 9, cells: [F('contractor', 'CONTRACTOR', 1), F('contractNo', 'CONTRACT No.', 1)] },
        { h: 9, cells: [F('project', 'PROJECT', 1, { bold: true, upper: true, size: 3 })] },
        { h: 15, cells: [{ w: 1, caption: 'TITLE', text: '{title}\n{subtitle}', bold: true, upper: true, size: 3.8, align: 'center' }] },
        { h: 8, cells: [F('drawnBy', 'DRAWN', 1), F('checkedBy', 'CHECKED', 1), F('approvedBy', 'APPROVED', 1), F('date', 'DATE', 1)] },
        { h: 8, cells: [F('clientDocNo', 'CLIENT DOCUMENT No.', 120), F('scale', 'SCALE', 30, { align: 'center' }), F('size', 'SIZE', 30, { align: 'center' })] },
        { h: 10, cells: [F('drawingNo', 'DRAWING No.', 120, { bold: true, size: 4 }), F('sheetNo', 'SHEET', 30, { align: 'center' }), F('rev', 'REV', 30, { bold: true, size: 4, align: 'center' })] },
      ],
    },
    {
      id: 'strip', name: 'Strip along the bottom', width: 180, full: true, rev: { place: 'left', rows: 4, h: 5 },
      rows: [
        { h: 12, cells: [logo(35, 2), F('client', 'CLIENT', 45), { w: 90, caption: 'TITLE', text: '{title}\n{subtitle}', bold: true, upper: true, size: 3.2 }, F('drawnBy', 'DRAWN', 20), F('checkedBy', 'CHECKED', 20), F('approvedBy', 'APPROVED', 20)] },
        { h: 12, cells: [F('company', 'COMPANY', 45, { bold: true }), F('project', 'PROJECT', 50, { upper: true }), F('drawingNo', 'DRAWING No.', 50, { bold: true, size: 3.5 }), F('sheetNo', 'SHEET', 18, { align: 'center' }), F('date', 'DATE', 22, { align: 'center' }), F('rev', 'REV', 12, { bold: true, size: 3.5, align: 'center' })] },
      ],
    },
  ].map(normalize);

  /** Templates in a file or the store: {templates, default}. Templates without an id, or with a taken one, get `uid()`. */
  function normalizeLibrary(lib, uid) {
    const seen = new Set(), list = (isObj(lib) && Array.isArray(lib.templates) ? lib.templates : []).map(normalize).filter(Boolean);
    for (const t of list) { if (!t.id || seen.has(t.id) || STARTERS.some(s => s.id === t.id)) t.id = uid(); seen.add(t.id); }
    const def = isObj(lib) ? str(lib.default, 60) : '';
    return { v: 1, templates: list, default: seen.has(def) || STARTERS.some(s => s.id === def) ? def : '' };
  }

  PID.TitleBlockLib = { FIELDS, AUTO, REV_KEYS, MAX, IMAGE, STARTERS, normalize, normalizeLibrary, isKey, keyFor, fill, grid,
    setCell, addCell, removeCell, addRow, moveCell, moveRow, moveLine, moveRowLine, edit };
})(window.PID);
