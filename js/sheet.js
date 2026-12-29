/* P&ID Designer — sheet.js
 * The drawing sheet: paper, border frame with ISO 5457 style zone markers, title block, revision table, the
 * auto-generated GENERAL INFORMATION legend column, the equipment header strip and the block items
 * (equipment data table, note box). See ARCHITECTURE.md §5.
 *
 * Everything is drawn in world units (1 mm = PID.MM units) with plain black ink and Arial, like a real drawing.
 * Sheet graphics carry no data-id and no pointer events (except the paper rect), so they never interfere with
 * item hit-testing.
 */
(function (PID) {
  'use strict';

  const S = PID.svg;
  const f = PID.fmt;
  const MM = PID.MM;
  const FONT = (PID.Symbols && PID.Symbols.FONT) || 'Arial, Helvetica, sans-serif';
  const INK = '#000000';
  const PAPER = '#ffffff';
  const ELLIPSIS = '…';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const str = v => (v === undefined || v === null ? '' : String(v));
  const up = v => str(v).toUpperCase();
  const tw = (s, size, bold) => PID.textWidth(s, size, bold);

  /* ================================================================================================================
   * Text helpers
   * ============================================================================================================== */

  /** Single-line text. y is the baseline. opts: {size, bold, anchor, italic, fill, cls}. */
  function text(g, x, y, s, opts = {}) {
    s = str(s);
    if (!s) return null;
    const el = S('text', {
      x, y, 'font-size': f(opts.size || 8, 2), 'font-weight': opts.bold ? 'bold' : null,
      'font-style': opts.italic ? 'italic' : null, 'text-anchor': opts.anchor && opts.anchor !== 'start' ? opts.anchor : null,
      fill: opts.fill || 'currentColor', class: opts.cls || null, text: s,
    });
    g.appendChild(el);
    return el;
  }

  /** Make `s` fit into maxW: shrink the font down to minRatio × size, then cut with an ellipsis. */
  function fit(s, size, maxW, bold, minRatio = 0.8) {
    s = str(s);
    if (maxW <= 0) return { t: '', size };
    const w = tw(s, size, bold);
    if (w <= maxW) return { t: s, size };
    const s2 = Math.max(size * minRatio, size * maxW / w);
    if (tw(s, s2, bold) <= maxW + 0.01) return { t: s, size: s2 };
    let t = s;
    while (t.length > 1 && tw(t + ELLIPSIS, s2, bold) > maxW) t = t.slice(0, -1);
    t = t.replace(/\s+$/, '');
    return { t: t + ELLIPSIS, size: s2 };
  }

  /** Text fitted into a width (shrink / ellipsis). */
  function fitText(g, x, y, s, maxW, opts = {}) {
    const r = fit(s, opts.size || 8, maxW, opts.bold, opts.minRatio);
    return text(g, x, y, r.t, Object.assign({}, opts, { size: r.size }));
  }

  /** Word-wrap one paragraph (or several, split on \n) to maxW. Over-long words are broken. */
  function wrap(s, size, maxW, bold) {
    const out = [];
    str(s).split(/\r?\n/).forEach(par => {
      const words = par.split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); return; }
      let line = '';
      for (let w of words) {
        while (tw(w, size, bold) > maxW && w.length > 1) {
          // break a word that is longer than the whole line
          let n = w.length - 1;
          while (n > 1 && tw(w.slice(0, n), size, bold) > maxW) n--;
          if (line) { out.push(line); line = ''; }
          out.push(w.slice(0, n));
          w = w.slice(n);
        }
        const cand = line ? line + ' ' + w : w;
        if (tw(cand, size, bold) <= maxW || !line) line = cand;
        else { out.push(line); line = w; }
      }
      if (line) out.push(line);
    });
    return out;
  }

  const hline = (g, x1, x2, y, sw) => g.appendChild(S('line', { x1, y1: y, x2, y2: y, 'stroke-width': sw }));
  const vline = (g, x, y1, y2, sw) => g.appendChild(S('line', { x1: x, y1, x2: x, y2, 'stroke-width': sw }));
  const rect = (g, r, sw, fill) => g.appendChild(S('rect', { x: r.x, y: r.y, width: Math.max(0, r.w), height: Math.max(0, r.h), fill: fill || 'none', 'stroke-width': sw }));

  /* ================================================================================================================
   * ISA-5.1 function letters
   * ============================================================================================================== */

  const ISA_FIRST = {
    A: 'Analysis', B: 'Burner / Combustion', C: 'Conductivity', D: 'Density', E: 'Voltage', F: 'Flow', G: 'Gauging',
    H: 'Hand', I: 'Current', J: 'Power', K: 'Time', L: 'Level', M: 'Moisture', N: "User's Choice", O: "User's Choice",
    P: 'Pressure', Q: 'Quantity', R: 'Radiation', S: 'Speed', T: 'Temperature', U: 'Multivariable', V: 'Vibration',
    W: 'Weight', X: 'Unclassified', Y: 'Event', Z: 'Position',
  };
  // first-letter modifiers (only when further letters follow)
  const ISA_MOD = { D: 'Differential', F: 'Ratio', J: 'Scanning', K: 'Rate of Change', M: 'Momentary', Q: 'Totalizing', S: 'Safety' };
  // succeeding letters: [noun (last letter), adjective (earlier letters)]
  const ISA_NEXT = {
    A: ['Alarm', 'Alarm'], B: ["User's Choice", "User's Choice"], C: ['Controller', 'Controlling'], D: ['Differential', 'Differential'],
    E: ['Element', 'Sensing'], G: ['Gauge', 'Viewing'], H: ['High', 'High'], I: ['Indicator', 'Indicating'],
    K: ['Control Station', 'Control Station'], L: ['Light', 'Light'], M: ['Middle', 'Middle'], N: ["User's Choice", "User's Choice"],
    O: ['Orifice', 'Restriction'], P: ['Test Point', 'Test Point'], Q: ['Totalizer', 'Totalizing'], R: ['Recorder', 'Recording'],
    S: ['Switch', 'Switching'], T: ['Transmitter', 'Transmitting'], U: ['Multifunction', 'Multifunction'], V: ['Valve', 'Valve'],
    W: ['Well', 'Well'], X: ['Accessory', 'Auxiliary'], Y: ['Relay / Converter', 'Computing'], Z: ['Actuator', 'Actuating'],
  };
  const ISA_QUAL = { H: 'High', L: 'Low', M: 'Middle' };

  /** 'FIC' -> 'Flow Indicating Controller', 'PSV' -> 'Pressure Safety Valve', 'LAHH' -> 'Level Alarm High High',
   *  'PDI' -> 'Differential Pressure Indicator', 'FQI' -> 'Flow Totalizing Indicator', 'TE' -> 'Temperature Element'. */
  function isaMeaning(fn) {
    const L = up(fn).replace(/[^A-Z]/g, '');
    if (!L) return '';
    const first = ISA_FIRST[L[0]];
    if (!first) return '';
    let variable = first;
    let i = 1;
    // a modifier needs at least one function letter after it; 'S' is only "Safety" in PSV / PSE (else Switch)
    while (i < L.length - 1 && ISA_MOD[L[i]]) {
      const m = L[i];
      if (m === 'S' && !/^[VE]$/.test(L[i + 1])) break;
      if (m === 'M' && L[i + 1] !== 'S') break;
      if (m === 'D') variable = 'Differential ' + variable;
      else if (m === 'F') variable = variable + ' Ratio';
      else variable = variable + ' ' + ISA_MOD[m];
      i++;
    }
    let rest = L.slice(i);
    // trailing alarm / switch qualifiers: H, L, HH, LL, HL ...
    const quals = [];
    const sw = /^(.*S)([OC])$/.exec(rest); // position switches: ZSO / ZSC
    const qm = sw ? null : /^(.*[AS])([HLM]+)$/.exec(rest);
    if (sw) { rest = sw[1]; quals.push(sw[2] === 'O' ? 'Open' : 'Closed'); }
    if (qm) { rest = qm[1]; for (const c of qm[2]) quals.push(ISA_QUAL[c]); }
    if (!rest) return `${variable} Instrument`;
    const words = [];
    for (let j = 0; j < rest.length; j++) {
      const c = rest[j], last = j === rest.length - 1;
      const e = ISA_NEXT[c];
      if (!e) { words.push(c); continue; }
      if (!last && c === 'C' && /[VK]/.test(rest[j + 1])) words.push('Control');
      else words.push(last ? e[0] : e[1]);
    }
    return [variable].concat(words, quals).join(' ');
  }

  /* ================================================================================================================
   * Geometry: frame, title block, revisions, legend, header
   * ============================================================================================================== */

  function sheetOf(doc) {
    const sh = (doc && doc.sheet) || (doc && doc.data && doc.data.sheet) || {};
    return sh;
  }

  /** Size factor of the sheet relative to A3 (zone strip, margins). */
  function sizeFactor(sh) {
    const W = +sh.width || 1587, H = +sh.height || 1123;
    return clamp(Math.sqrt((W * H) / (1587 * 1123)), 0.85, 1.6);
  }

  const templateOf = sh => (sh.tbTemplate && Array.isArray(sh.tbTemplate.rows) ? sh.tbTemplate : null);

  /** Distances from the paper edge, [left, top, right, bottom]: `frame` = the border, `outer` = the zone strip around it. */
  function margins(sh) {
    const z = sizeFactor(sh), t = templateOf(sh), own = t && t.border.margins;
    if (own) return { frame: own.map(m => m * MM), outer: own.map(m => Math.max(1.5, m - 5) * MM), z };
    return { outer: Array(4).fill(3.5 * MM * z), frame: Array(4).fill(9 * MM * z), z };
  }

  /** Drawable frame rect inside the border. */
  function frame(doc) {
    const sh = sheetOf(doc);
    const W = +sh.width || 1587, H = +sh.height || 1123;
    const m = margins(sh).frame;
    return { x: m[0], y: m[1], w: Math.max(10, W - (m[0] + m[2])), h: Math.max(10, H - (m[1] + m[3])) };
  }

  /** Title block scale: title block width = clamp(0.22 × frame width, 440, 760); everything inside scales with it. */
  function tbMetrics(fr) {
    const w = clamp(0.22 * fr.w, 440, 760);
    const width = Math.min(w, fr.w); // tiny custom sheets
    const k = clamp(width / 560, 0.8, 1.3);
    return { w: width, k };
  }

  // title-block row heights (× k)
  const TB_ROWS = { company: 34, project: 30, title: 52, number: 32, people: 28 };
  const TB_H = Object.values(TB_ROWS).reduce((a, b) => a + b, 0);
  const REV_ROW = 15; // revision row / header height (× k)
  const REV_MIN_ROWS = 3;

  function revisionRows(sh, fr, k) {
    const n = Array.isArray(sh.revisions) ? sh.revisions.length : 0;
    const maxRows = Math.max(REV_MIN_ROWS, Math.floor((fr.h * 0.35) / (REV_ROW * k)) - 1);
    return clamp(Math.max(REV_MIN_ROWS, n), REV_MIN_ROWS, maxRows);
  }

  /** Title block and revision table of a template: {titleBlock, revisions, mm}. `mm` = a template millimetre in drawing
   *  units; it is smaller than on paper only when the sheet has no room for the block. */
  function templateLayout(sh, t, fr) {
    const right = fr.x + fr.w, bottom = fr.y + fr.h, g = PID.TitleBlockLib.grid(t);
    const mm = MM * Math.min(1, t.full ? 1 : fr.w / (t.width * MM), fr.h * 0.6 / (g.h * MM));
    const h = g.h * mm, n = (sh.revisions || []).length, side = t.rev.place === 'left';
    let w = t.full ? fr.w : t.width * mm, revisions = null;
    const rh = t.rev.h * mm, most = Math.max(1, Math.floor((side ? h : fr.h * 0.35) / rh) - 1);
    const table = { rh, cols: t.rev.cols.map(c => [c.caption, c.key, c.w / t.rev.cols.reduce((a, x) => a + x.w, 0), c.key === 'description' ? 'start' : 'center']) };
    if (side) {
      const rw = t.full ? fr.w * 0.3 : Math.min(120 * mm, fr.w - w);
      if (rw > 60 * mm) {
        if (t.full) w -= rw;
        revisions = Object.assign({ x: right - w - rw, y: bottom - h, w: rw, h, rows: most }, table);
      }
    }
    const titleBlock = { x: right - w, y: bottom - h, w, h };
    if (!revisions && t.rev.place !== 'none') {
      const rows = Math.min(Math.max(t.rev.rows, n), Math.max(t.rev.rows, most)), rw = Math.min(w, t.width * mm);
      revisions = Object.assign({ x: right - rw, y: titleBlock.y - (rows + 1) * rh, w: rw, h: (rows + 1) * rh, rows }, table);
    }
    return { titleBlock, revisions, mm };
  }

  /** {paper, frame, titleBlock, revisions, legend, header, k}. Hidden parts are null. */
  function layout(doc) {
    const sh = sheetOf(doc);
    const W = +sh.width || 1587, H = +sh.height || 1123;
    const fr = frame(doc);
    const { w: tbW, k } = tbMetrics(fr);
    const right = fr.x + fr.w;
    const bottom = fr.y + fr.h;
    let titleBlock = null, revisions = null, legend = null, header = null;
    let colTop = bottom; // top of the title block + revision stack
    const own = templateOf(sh);
    let mm = MM;
    if (sh.showTitleBlock !== false && own) {
      ({ titleBlock, revisions, mm } = templateLayout(sh, own, fr));
      colTop = Math.min(titleBlock.y, revisions ? revisions.y : bottom);
    } else if (sh.showTitleBlock !== false) {
      const h = Math.min(TB_H * k, fr.h);
      titleBlock = { x: right - tbW, y: bottom - h, w: tbW, h };
      const rows = revisionRows(sh, fr, k);
      const rh = (rows + 1) * REV_ROW * k;
      revisions = { x: right - tbW, y: titleBlock.y - rh, w: tbW, h: rh, rows };
      colTop = revisions.y;
    }
    if (sh.showLegend) {
      // same width as the title block; on narrow (portrait) sheets a slimmer column keeps room for the drawing
      const lw = tbW > 0.45 * fr.w ? clamp(0.36 * fr.w, Math.min(240, tbW), tbW) : tbW;
      const h = colTop - fr.y;
      if (h > 60) legend = { x: right - lw, y: fr.y, w: lw, h };
    }
    if (sh.showEquipmentHeader) {
      const hk = headerScale(fr);
      const w = (legend ? legend.x : right) - fr.x;
      header = { x: fr.x, y: fr.y, w, h: 46 * hk };
    }
    return { paper: { x: 0, y: 0, w: W, h: H }, frame: fr, titleBlock, revisions, legend, header, k, mm };
  }

  /* ================================================================================================================
   * Paper, frame and zones
   * ============================================================================================================== */

  let filterSeq = 0;

  function drawPaper(root, sh, opts) {
    const W = +sh.width || 1587, H = +sh.height || 1123;
    if (opts.shadow) {
      const id = `pid-sheet-shadow-${++filterSeq}`;
      const defs = S('defs');
      const flt = S('filter', { id, x: -0.05, y: -0.05, width: 1.1, height: 1.1 });
      flt.appendChild(S('feGaussianBlur', { stdDeviation: 6 }));
      defs.appendChild(flt);
      root.appendChild(defs);
      root.appendChild(S('rect', {
        class: 'sheet-shadow', x: 1, y: 4, width: W, height: H, fill: '#000000', 'fill-opacity': 0.28,
        filter: `url(#${id})`, 'pointer-events': 'none',
      }));
    }
    if (opts.paper !== false) {
      root.appendChild(S('rect', {
        class: 'paper sheet-paper', 'data-role': 'paper', x: 0, y: 0, width: W, height: H, fill: PAPER, stroke: 'none',
      }));
    }
  }

  const ZONE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // ISO 5457 omits I and O

  function drawFrame(g, sh, L) {
    const fr = L.frame;
    const W = L.paper.w, H = L.paper.h;
    const { outer: [oL, oT, oR, oB], z } = margins(sh), own = templateOf(sh);
    const ink = S('g', { class: 'sheet-frame', 'data-role': 'frame', stroke: INK, fill: 'none' });
    g.appendChild(ink);
    if (sh.showZones !== false) {
      const o = { x: oL, y: oT, w: W - (oL + oR), h: H - (oT + oB) };
      rect(ink, o, 0.6);
      const zg = S('g', { class: 'sheet-zones', fill: INK, stroke: 'none', 'text-anchor': 'middle' });
      const size = clamp((fr.y - oT) * 0.5, 7, 13);
      const nx = Math.max(2, Math.round(W / (50 * MM) / 2) * 2);
      const ny = Math.max(2, Math.round(H / (50 * MM) / 2) * 2);
      const zw = fr.w / nx, zh = fr.h / ny;
      const ticks = S('g', { class: 'sheet-ticks', stroke: INK, 'stroke-width': 0.6 });
      const midTop = (oT + fr.y) / 2;
      const midBot = (H - oB + fr.y + fr.h) / 2;
      const midL = (oL + fr.x) / 2;
      const midR = (W - oR + fr.x + fr.w) / 2;
      for (let i = 0; i < nx; i++) {
        const cx = fr.x + zw * (i + 0.5);
        const label = String(i + 1);
        text(zg, cx, midTop + size * 0.36, label, { size, anchor: 'middle' });
        text(zg, cx, midBot + size * 0.36, label, { size, anchor: 'middle' });
        if (i > 0) {
          const x = fr.x + zw * i;
          vline(ticks, x, oT, fr.y, 0.6);
          vline(ticks, x, fr.y + fr.h, H - oB, 0.6);
        }
      }
      for (let j = 0; j < ny; j++) {
        const cy = fr.y + zh * (j + 0.5);
        const label = ZONE_LETTERS[j % ZONE_LETTERS.length] + (j >= ZONE_LETTERS.length ? String(Math.floor(j / ZONE_LETTERS.length)) : '');
        text(zg, midL, cy + size * 0.36, label, { size, anchor: 'middle' });
        text(zg, midR, cy + size * 0.36, label, { size, anchor: 'middle' });
        if (j > 0) {
          const y = fr.y + zh * j;
          hline(ticks, oL, fr.x, y, 0.6);
          hline(ticks, fr.x + fr.w, W - oR, y, 0.6);
        }
      }
      // centring marks (ISO 5457): heavy strokes from the trimmed edge into the frame at the middle of each side
      const cm = S('g', { class: 'sheet-centring', stroke: INK, 'stroke-width': 1.4 });
      const into = 2.5 * MM * z;
      vline(cm, W / 2, 0, fr.y + into, 1.4);
      vline(cm, W / 2, fr.y + fr.h - into, H, 1.4);
      hline(cm, 0, fr.x + into, H / 2, 1.4);
      hline(cm, fr.x + fr.w - into, W, H / 2, 1.4);
      ink.appendChild(ticks);
      if (!own || own.border.centring) ink.appendChild(cm);
      ink.appendChild(zg);
    }
    if (sh.showBorder !== false) rect(ink, fr, own ? own.border.line * MM : 1.6);
  }

  /* ================================================================================================================
   * Title block
   * ============================================================================================================== */

  /** A ruled cell: small caption top-left, value below. opts: {size, bold, align:'left'|'center', lines:[...]} */
  function cell(g, x, y, w, h, caption, value, k, opts = {}) {
    const cap = 6.5 * k;
    const pad = 4 * k;
    if (caption) text(g, x + pad * 0.75, y + cap + 2.2 * k, caption, { size: cap, fill: INK, cls: 'tb-cap' });
    const lines = opts.lines || [{ t: value, size: opts.size || 10 * k, bold: opts.bold }];
    const items = lines.filter(l => str(l.t));
    if (!items.length) return;
    const capArea = caption ? cap + 3.5 * k : 0;
    const gap = 2.5 * k;
    const total = items.reduce((a, l) => a + l.size, 0) + gap * (items.length - 1);
    let yy = y + capArea + (h - capArea - total) / 2;
    const center = opts.align === 'center';
    for (const l of items) {
      yy += l.size;
      const tx = center ? x + w / 2 : x + pad;
      fitText(g, tx, yy - l.size * 0.14, l.t, w - 2 * pad, { size: l.size, bold: l.bold, anchor: center ? 'middle' : 'start', fill: INK, minRatio: 0.7, cls: 'tb-val' });
      yy += gap;
    }
  }

  function drawTitleBlock(g, sh, r, k) {
    const tb = sh.titleBlock || {};
    const blk = S('g', { class: 'sheet-titleblock', 'data-role': 'title-block' });
    const ruling = S('g', { stroke: INK, fill: 'none' });
    const txt = S('g', { fill: INK, stroke: 'none' });
    blk.append(S('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: PAPER, stroke: 'none' }), ruling, txt);
    g.appendChild(blk);
    const x = r.x, w = r.w;
    let y = r.y;
    const rows = [];
    const H = key => TB_ROWS[key] * k;
    // row 1: company | client
    {
      const h = H('company'), c1 = w * 0.6;
      cell(txt, x, y, c1, h, 'COMPANY', tb.company, k, { size: 12 * k, bold: true });
      cell(txt, x + c1, y, w - c1, h, 'CLIENT', tb.client, k, { size: 10 * k });
      vline(ruling, x + c1, y, y + h, 0.6);
      y += h; rows.push(y);
    }
    // row 2: project
    {
      const h = H('project');
      cell(txt, x, y, w, h, 'PROJECT', up(tb.project), k, { size: 10.5 * k, bold: true });
      y += h; rows.push(y);
    }
    // row 3: drawing title + subtitle
    {
      const h = H('title');
      const lines = [{ t: up(tb.title || 'PIPING & INSTRUMENT DIAGRAM'), size: 13 * k, bold: true }];
      if (str(tb.subtitle).trim()) lines.push({ t: up(tb.subtitle), size: 10.5 * k });
      cell(txt, x, y, w, h, 'TITLE', '', k, { lines });
      y += h; rows.push(y);
    }
    // row 4: drawing number | rev | scale | sheet
    {
      const h = H('number');
      const cols = [['DWG No.', tb.drawingNo, 0.44, { size: 12 * k, bold: true }], ['REV', tb.rev, 0.12, { size: 12 * k, bold: true, align: 'center' }],
        ['SCALE', tb.scale, 0.2, { size: 10 * k, align: 'center' }], ['SHEET', tb.sheetNo, 0.24, { size: 10 * k, align: 'center' }]];
      let cx = x;
      cols.forEach(([cap, val, frac, o], i) => {
        const cw = i === cols.length - 1 ? x + w - cx : w * frac;
        cell(txt, cx, y, cw, h, cap, val, k, o);
        if (i > 0) vline(ruling, cx, y, y + h, 0.6);
        cx += cw;
      });
      y += h; rows.push(y);
    }
    // row 5: drawn | checked | approved | date
    {
      const h = r.y + r.h - y;
      const cols = [['DRAWN', tb.drawnBy], ['CHECKED', tb.checkedBy], ['APPROVED', tb.approvedBy], ['DATE', tb.date]];
      const cw = w / cols.length;
      cols.forEach(([cap, val], i) => {
        cell(txt, x + cw * i, y, cw, h, cap, val, k, { size: 9.5 * k });
        if (i > 0) vline(ruling, x + cw * i, y, y + h, 0.6);
      });
    }
    rows.slice(0, -1).forEach((yy, i) => hline(ruling, x, x + w, yy, i === 2 ? 0.9 : 0.6));
    hline(ruling, x, x + w, rows[rows.length - 1], 0.6);
    rect(ruling, r, 1.2);
  }

  /** The title block of a template (js/titleblock-lib.js) in box r; `mm` = one millimetre. opts.empty: placeholders stay. */
  function drawTemplate(g, sh, t, r, mm, opts = {}) {
    const blk = S('g', { class: 'sheet-titleblock', 'data-role': 'title-block' });
    const ruling = S('g', { stroke: INK, fill: 'none' }), txt = S('g', { fill: INK, stroke: 'none' });
    blk.append(S('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: PAPER, stroke: 'none' }), ruling, txt);
    g.appendChild(blk);
    for (const q of PID.TitleBlockLib.grid(t, r.w / mm).cells) {
      const c = q.cell, x = r.x + q.x * mm, y = r.y + q.y * mm, w = q.w * mm, h = q.h * mm, pad = Math.min(1.2 * mm, w / 8), cap = 1.6 * mm;
      if (q.x > 0.01) vline(ruling, x, y, y + h, 0.7);
      if (q.y > 0.01) hline(ruling, x, x + w, y, 0.7);
      if (c.caption) fitText(txt, x + pad * 0.8, y + cap + 0.4 * mm, c.caption, w - 1.6 * pad, { size: cap, fill: INK, cls: 'tb-cap', minRatio: 0.6 });
      const top = c.caption ? cap + 0.7 * mm : 0.4 * mm, room = h - top - 0.4 * mm, wide = w - 2 * pad;
      if (c.image) {
        if (room > 0 && wide > 0) txt.appendChild(S('image', { href: c.image, x: x + pad, y: y + top, width: wide, height: room, preserveAspectRatio: 'xMidYMid meet' }));
        continue;
      }
      let s = opts.empty ? c.text : PID.TitleBlockLib.fill(c.text, sh);
      if (c.upper) s = up(s);
      const lines = scale => (c.wrap ? wrap(s, c.size * mm * scale, wide, c.bold).map(t => ({ t, size: c.size * mm * scale, bold: c.bold }))
        : s.split('\n').map((t, i) => ({ t, size: c.size * mm * scale * (i ? 0.8 : 1), bold: c.bold && !i }))).filter(l => l.t.trim());
      const high = l => l.reduce((a, o) => a + o.size * 1.2, 0);
      let scale = 1, l = lines(1);
      while (high(l) > room && scale > 0.4) { scale -= 0.05; l = lines(scale); }
      let yy = y + top + (room - high(l)) / 2;
      const tx = c.align === 'center' ? x + w / 2 : c.align === 'right' ? x + w - pad : x + pad;
      for (const o of l) {
        fitText(txt, tx, yy + o.size * 0.95, o.t, wide, { size: o.size, bold: o.bold, anchor: { left: 'start', center: 'middle', right: 'end' }[c.align], fill: INK, minRatio: 0.6, cls: 'tb-val' });
        yy += o.size * 1.2;
      }
    }
    rect(ruling, r, 1.4);
    return blk;
  }

  /* ================================================================================================================
   * Revision table (ISO style: header row next to the title block, revisions growing upward, newest on top)
   * ============================================================================================================== */

  const REV_COLUMNS = [['REV', 'rev', 0.08, 'center'], ['DATE', 'date', 0.15, 'center'], ['DESCRIPTION', 'description', 0.44, 'start'],
    ['BY', 'by', 0.11, 'center'], ['CHK', 'checked', 0.11, 'center'], ['APPR', 'approved', 0.11, 'center']];

  function drawRevisions(g, sh, r, k) {
    const blk = S('g', { class: 'sheet-revisions', 'data-role': 'revisions' });
    const ruling = S('g', { stroke: INK, fill: 'none' });
    const txt = S('g', { fill: INK, stroke: 'none' });
    blk.append(S('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: PAPER, stroke: 'none' }), ruling, txt);
    g.appendChild(blk);
    const rh = r.rh || REV_ROW * k, REV_COLS = r.cols || REV_COLUMNS;
    if (r.rh) k = r.rh / REV_ROW;
    const revs = (Array.isArray(sh.revisions) ? sh.revisions : []).filter(v => v && typeof v === 'object');
    const shown = revs.slice(Math.max(0, revs.length - r.rows)); // newest ones when there are too many
    const xs = [];
    let cx = r.x;
    REV_COLS.forEach(([, , frac], i) => { xs.push(cx); cx += i === REV_COLS.length - 1 ? 0 : r.w * frac; });
    const colW = i => (i === REV_COLS.length - 1 ? r.x + r.w - xs[i] : r.w * REV_COLS[i][2]);
    const cellText = (i, y, val, size, bold) => {
      const [, , , align] = REV_COLS[i];
      const pad = 3.5 * k, cw = colW(i);
      const tx = align === 'center' ? xs[i] + cw / 2 : xs[i] + pad;
      fitText(txt, tx, y + rh / 2 + size * 0.36, val, cw - 2 * pad, { size, bold, anchor: align === 'center' ? 'middle' : 'start', fill: INK, minRatio: 0.75 });
    };
    // header row at the bottom
    const hy = r.y + r.h - rh;
    REV_COLS.forEach(([cap], i) => cellText(i, hy, cap, 6.8 * k, true));
    // revision rows: oldest directly above the header, newest at the top of the filled rows
    shown.forEach((rev, n) => {
      const y = hy - rh * (n + 1);
      REV_COLS.forEach(([, key], i) => cellText(i, y, key === 'description' ? up(rev[key]) : str(rev[key]), 7.6 * k, key === 'rev'));
    });
    for (let n = 1; n <= r.rows; n++) hline(ruling, r.x, r.x + r.w, hy - rh * (n - 1), n === 1 ? 0.9 : 0.5);
    xs.slice(1).forEach(x => vline(ruling, x, r.y, r.y + r.h, 0.5));
    rect(ruling, r, 1.2);
  }

  /* ================================================================================================================
   * Legend content
   * ============================================================================================================== */

  const VALVE_CATS = ['Valves', 'Actuated Valves', 'Relief & Regulators'];
  const INSTR_CATS = ['Instruments', 'Primary Elements'];
  // instrument location -> built-in bubble that shows it (legend style rows)
  const INSTR_LOC_DEF = { field: 'inst.field', panel: 'inst.panel', panelBehind: 'inst.panel.behind', local: 'inst.local',
    dcs: 'inst.dcs', dcsBehind: 'inst.dcs.behind', computer: 'inst.computer', plc: 'inst.plc' };
  const INSTR_LOC_LABEL = { localBehind: 'Instrument behind local / auxiliary panel' };
  const EQUIP_CATS = ['Pumps', 'Compressors & Blowers', 'Drivers', 'Heat Exchangers', 'Heating & Cooling', 'Vessels & Tanks',
    'Columns & Reactors', 'Separators & Filters', 'Solids Handling'];

  function symbolDef(doc, item) {
    let def = null;
    try { def = doc && typeof doc.symbolDef === 'function' ? doc.symbolDef(item) : PID.Symbols.get(item.symbol); } catch (e) { def = null; }
    return def || null;
  }

  const catIndex = def => {
    const cats = PID.Symbols.CATEGORIES || [];
    const i = cats.indexOf(def.category);
    return i < 0 ? cats.length : i;
  };

  /** The items that are printed: legend and equipment header explain the issued drawing, so they leave out the layers
   *  that are hidden or do not print (js/layers-lib.js). */
  function printedItems(doc) {
    const items = (doc && doc.items) || [], LL = PID.LayerLib;
    const states = LL && items.length ? LL.states(doc) : null;
    return states ? items.filter(it => it && LL.isPrinted(states.get(it.id))) : items;
  }

  /** Everything the legend shows, as plain data (also used as a change signature). */
  function legendData(doc) {
    const sh = sheetOf(doc);
    const items = printedItems(doc);
    const lineSet = new Set();
    const valves = new Map(), equipment = new Map(), others = new Map(), instrStyles = new Map(), instrSyms = new Map();
    const fns = new Map();
    for (const it of items) {
      if (!it) continue;
      if (it.type === 'pipe') { lineSet.add(PID.LineTypes[it.lineType] ? it.lineType : 'process'); continue; }
      if (it.type !== 'component') continue;
      const def = symbolDef(doc, it);
      if (!def || def.missing || def.legend === false) continue;
      if (def.instrument) {
        // one style row per bubble location (field / main panel / DCS ...), not per function preset; special shapes
        // (interlock diamond, pilot light, custom instruments) get their own row
        const loc = str((it.props && it.props.loc) || (def.defaults && def.defaults.loc)).trim();
        const special = def.custom || !loc || def.id === 'inst.interlock' || def.id === 'inst.light';
        const key = special ? def.id : 'loc:' + loc;
        if (!instrStyles.has(key)) {
          const base = special ? def : (PID.Symbols.get(INSTR_LOC_DEF[loc]) || def);
          instrStyles.set(key, { def: base, loc: special ? '' : loc });
        }
        const fn = up(it.props && it.props.fn).replace(/[^A-Z]/g, '');
        if (fn && !fns.has(fn)) fns.set(fn, def);
        continue;
      }
      const bucket = VALVE_CATS.includes(def.category) ? valves
        : INSTR_CATS.includes(def.category) ? instrSyms
          : (def.equipment || EQUIP_CATS.includes(def.category)) ? equipment : others;
      if (!bucket.has(def.id)) bucket.set(def.id, { def, props: Object.assign({}, it.props || {}) });
    }
    const byCat = (a, b) => catIndex(a.def) - catIndex(b.def) || str(a.def.name).localeCompare(str(b.def.name));
    // one row per legend text (left / right stream flags share 'STREAM FLAG')
    const symRows = m => {
      const seen = new Set();
      return Array.from(m.values()).sort(byCat)
        .map(e => ({ kind: 'symbol', def: e.def, props: e.props, label: up(e.def.legend || e.def.name || e.def.id) }))
        .filter(r => (seen.has(r.label) ? false : (seen.add(r.label), true)));
    };
    const sections = [];
    const lines = PID.LineTypes.order.filter(k => lineSet.has(k)).map(k => ({ kind: 'line', type: k, label: up(PID.LineTypes[k].name) }));
    if (lines.length) sections.push({ title: 'LINES', rows: lines });
    const instr = [];
    Array.from(instrStyles.values()).sort((a, b) => str(a.def.name).localeCompare(str(b.def.name)))
      .forEach(({ def, loc }) => {
        const props = { fn: '', loop: '' };
        if (loc) props.loc = loc;
        const label = def.id === INSTR_LOC_DEF[loc] || !loc ? (def.legend || def.name) : (INSTR_LOC_LABEL[loc] || def.legend || def.name);
        instr.push({ kind: 'instrument', def, props, label: up(label) });
      });
    Array.from(fns.keys()).sort().forEach(fn => {
      const meaning = isaMeaning(fn);
      instr.push({ kind: 'instrument', def: fns.get(fn), props: { fn, loop: '' }, tag: fn, label: meaning ? `${fn} – ${up(meaning)}` : fn });
    });
    symRows(instrSyms).forEach(r => instr.push(r));
    if (instr.length) sections.push({ title: 'INSTRUMENTS', rows: instr });
    const v = symRows(valves);
    if (v.length) sections.push({ title: 'VALVES', rows: v });
    const e = symRows(equipment);
    if (e.length) sections.push({ title: 'EQUIPMENT', rows: e });
    const o = symRows(others);
    if (o.length) sections.push({ title: 'OTHER', rows: o });
    const abbr = (Array.isArray(sh.abbreviations) ? sh.abbreviations : [])
      .map(a => (Array.isArray(a) ? a : [a && a.abbr, a && a.text]))
      .filter(a => str(a[0]).trim() || str(a[1]).trim())
      .map(a => ({ kind: 'abbr', abbr: up(a[0]).trim(), label: up(a[1]).trim() }));
    if (abbr.length) sections.push({ title: 'ABBREVIATIONS', rows: abbr });
    const notes = (Array.isArray(sh.notes) ? sh.notes : []).map(str).filter(n => n.trim())
      .map((n, i) => ({ kind: 'note', n: i + 1, label: up(n) }));
    if (notes.length) sections.push({ title: 'NOTES', rows: notes, single: true });
    return sections;
  }

  // legend metrics (× k × s)
  const LG = { head: 20, secHead: 16, secPad: 5, line: 15, symbol: 22, instrument: 26, abbr: 11.5, noteLine: 10.5,
    slot: 44, slotH: 18, gap: 8, font: 7.4, secFont: 8.6, headFont: 10 };

  function rowHeight(row, u, colW) {
    switch (row.kind) {
      case 'line': return LG.line * u;
      case 'symbol': return LG.symbol * u;
      case 'instrument': return LG.instrument * u;
      case 'abbr': return LG.abbr * u;
      case 'note': {
        const lines = wrap(row.label, LG.font * u, colW - 16 * u, false);
        row._lines = lines;
        return Math.max(1, lines.length) * LG.noteLine * u + 1.5 * u;
      }
      case 'more': return LG.abbr * u;
      default: return LG.abbr * u;
    }
  }

  /** Height of a section at unit u with `cols` columns. Returns {h, cols:[[rows...]...], colW}. */
  function measureSection(sec, u, width, cols) {
    const pad = 6 * u;
    const ncols = sec.single ? 1 : cols;
    const colW = (width - 2 * pad - (ncols - 1) * 10 * u) / ncols;
    const rows = sec.rows;
    const hs = rows.map(r => rowHeight(r, u, colW));
    let split = [rows.map((r, i) => ({ r, h: hs[i] }))];
    let body = hs.reduce((a, b) => a + b, 0);
    if (ncols > 1 && rows.length > 1) {
      // balanced column split (keeps the row order down each column)
      const per = Math.ceil(rows.length / ncols);
      split = [];
      body = 0;
      for (let c = 0; c < ncols; c++) {
        const part = rows.slice(c * per, (c + 1) * per).map((r, i) => ({ r, h: hs[c * per + i] }));
        if (!part.length) continue;
        split.push(part);
        body = Math.max(body, part.reduce((a, b) => a + b.h, 0));
      }
    }
    return { h: LG.secHead * u + body + LG.secPad * u, split, colW, pad };
  }

  function planLegend(sections, box, k) {
    const avail = box.h - LG.head * k;
    const tryPlan = (u, cols, secs) => {
      const ms = secs.map(s => measureSection(s, u, box.w, s.rows.length > 3 ? cols : 1));
      const h = ms.reduce((a, m) => a + m.h, 0);
      return h <= avail ? { u, ms, secs, h } : null;
    };
    for (const cols of [1, 2]) {
      for (let s = 1; s >= 0.64; s -= 0.06) {
        const p = tryPlan(k * s, cols, sections);
        if (p) return p;
      }
    }
    // still too much: truncate the longest sections at the smallest scale and add a "… n more" row
    const u = k * 0.64;
    const secs = sections.map(s => Object.assign({}, s, { rows: s.rows.slice(), dropped: 0 }));
    for (let guard = 0; guard < 2000; guard++) {
      const p = tryPlan(u, 2, secs.map(s => (s.dropped ? Object.assign({}, s, { rows: s.rows.concat([{ kind: 'more', label: `${ELLIPSIS} ${s.dropped} MORE` }]) }) : s)));
      if (p) return p;
      const longest = secs.reduce((a, b) => (b.rows.length > (a ? a.rows.length : 0) ? b : a), null);
      if (!longest || longest.rows.length <= 1) {
        // drop whole sections from the end
        const last = secs.pop();
        if (!last) break;
        continue;
      }
      longest.rows.pop();
      longest.dropped++;
    }
    return { u, ms: [], secs: [], h: 0 };
  }

  /** Line sample drawn with the real line style (dash + decorations). */
  function drawLineSample(g, type, x1, x2, y) {
    const lt = PID.LineTypes.get(type);
    const sw = Math.min(lt.width, 2.5);
    const pts = [[x1, y], [x2, y]];
    const deco = PID.LineTypes.decorate(pts, lt, { width: sw });
    const gg = S('g', { stroke: INK, fill: 'none' });
    if (deco.wave) gg.appendChild(S('path', { d: deco.wave, 'stroke-width': sw }));
    else gg.appendChild(S('path', { d: `M${f(x1)} ${f(y)}H${f(x2)}`, 'stroke-width': sw, 'stroke-dasharray': lt.dash || null }));
    if (deco.strokes) gg.appendChild(S('path', { d: deco.strokes, 'stroke-width': Math.max(0.8, sw), 'stroke-linecap': 'round' }));
    if (deco.fills) gg.appendChild(S('path', { d: deco.fills, fill: INK, stroke: 'none' }));
    for (const r of deco.rings) gg.appendChild(S('circle', { cx: r.x, cy: r.y, r: r.r, fill: PAPER, 'stroke-width': Math.max(0.8, sw) }));
    g.appendChild(gg);
  }

  /** Symbol miniature fitted (aspect kept) into a slot centred at (cx, cy). */
  function drawMini(g, def, props, tag, cx, cy, slotW, slotH) {
    const w = +def.w || 20, h = +def.h || 20;
    const s = Math.min(slotW / w, slotH / h, 1.4);
    const sg = S('g', { class: 'legend-sym', transform: `translate(${f(cx - (w * s) / 2)},${f(cy - (h * s) / 2)}) scale(${f(s, 5)})`, color: INK });
    try {
      PID.Symbols.renderInto(sg, def, { props: Object.assign({}, def.defaults || {}, props || {}), tag: tag || '', scale: s, swScale: 1 / 1.4 });
    } catch (e) {
      console.warn('[PID.Sheet] legend symbol failed:', def && def.id, e);
    }
    g.appendChild(sg);
  }

  function drawLegend(g, doc, box, k, sections) {
    const blk = S('g', { class: 'sheet-legend', 'data-role': 'legend' });
    const ruling = S('g', { stroke: INK, fill: 'none' });
    const txt = S('g', { fill: INK, stroke: 'none' });
    const art = S('g', { class: 'legend-art' });
    blk.append(S('rect', { x: box.x, y: box.y, width: box.w, height: box.h, fill: PAPER, stroke: 'none' }), art, ruling, txt);
    g.appendChild(blk);
    // header
    const hh = LG.head * k;
    text(txt, box.x + box.w / 2, box.y + hh / 2 + LG.headFont * k * 0.36, 'GENERAL INFORMATION', { size: LG.headFont * k, bold: true, anchor: 'middle', fill: INK });
    hline(ruling, box.x, box.x + box.w, box.y + hh, 0.9);
    const plan = planLegend(sections, box, k);
    const u = plan.u;
    let y = box.y + hh;
    plan.secs.forEach((sec, si) => {
      const m = plan.ms[si];
      // section title, underlined like a drawing note heading
      const ty = y + LG.secHead * u * 0.72;
      const tx = box.x + m.pad;
      text(txt, tx, ty, `${sec.title}:`, { size: LG.secFont * u, bold: true, fill: INK });
      hline(ruling, tx, tx + tw(`${sec.title}:`, LG.secFont * u, true), ty + 1.6 * u, 0.6);
      const top = y + LG.secHead * u;
      m.split.forEach((col, ci) => {
        const cx0 = box.x + m.pad + ci * (m.colW + 10 * u);
        let ry = top;
        col.forEach(({ r, h }) => { drawLegendRow(art, txt, r, cx0, ry, m.colW, h, u); ry += h; });
      });
      y += m.h;
      if (si < plan.secs.length - 1) hline(ruling, box.x, box.x + box.w, y, 0.6);
    });
    rect(ruling, box, 1.2);
  }

  function drawLegendRow(art, txt, r, x, y, w, h, u) {
    const slot = LG.slot * u;
    const font = LG.font * u;
    const mid = y + h / 2;
    const tx = x + slot + LG.gap * u;
    const tmax = x + w - tx;
    switch (r.kind) {
      case 'line':
        drawLineSample(art, r.type, x + 2 * u, x + slot - 2 * u, mid);
        fitText(txt, tx, mid + font * 0.36, r.label, tmax, { size: font, fill: INK });
        break;
      case 'symbol':
        drawMini(art, r.def, r.props, '', x + slot / 2, mid, slot - 8 * u, (LG.slotH - 1) * u);
        fitText(txt, tx, mid + font * 0.36, r.label, tmax, { size: font, fill: INK });
        break;
      case 'instrument':
        drawMini(art, r.def, r.props, r.tag || '', x + slot / 2, mid, slot - 8 * u, (LG.instrument - 3) * u);
        fitText(txt, tx, mid + font * 0.36, r.label, tmax, { size: font, fill: INK, minRatio: 0.85 });
        break;
      case 'abbr': {
        const aw = Math.min(slot, w * 0.3);
        fitText(txt, x + 2 * u, mid + font * 0.36, r.abbr, aw - 4 * u, { size: font, bold: true, fill: INK });
        fitText(txt, x + aw + 2 * u, mid + font * 0.36, r.label, w - aw - 2 * u, { size: font, fill: INK });
        break;
      }
      case 'note': {
        const lines = r._lines || [r.label];
        const lh = LG.noteLine * u;
        text(txt, x + 2 * u, y + lh * 0.78, `${r.n}.`, { size: font, bold: true, fill: INK });
        lines.forEach((ln, i) => text(txt, x + 16 * u, y + lh * (i + 0.78), ln, { size: font, fill: INK }));
        break;
      }
      case 'more':
        text(txt, x + 2 * u, mid + font * 0.36, r.label, { size: font, italic: true, fill: INK });
        break;
      default: break;
    }
  }

  /* ================================================================================================================
   * Equipment header strip
   * ============================================================================================================== */

  function headerScale(fr) {
    return clamp(fr.w / 1500, 0.85, 1.5);
  }

  const splitTag = tag => {
    const m = /^(.*?)(\d+)([A-Z]?)$/i.exec(str(tag).trim());
    return m ? { prefix: m[1], num: m[2], suffix: m[3] } : null;
  };
  const plural = name => {
    const n = up(name).trim();
    if (!n || /S$/.test(n)) return n;
    if (/(X|CH|SH)$/.test(n)) return n + 'ES';
    return n + 'S';
  };

  /** Equipment header groups: [{tag, desc, x}] sorted by x. Adjacent equipment of the same symbol type and tag prefix
   *  is combined ('P-100/101' + 'PUMPS'). */
  function headerData(doc) {
    const items = printedItems(doc);
    const eq = [];
    for (const it of items) {
      if (!it || it.type !== 'component') continue;
      const def = symbolDef(doc, it);
      if (!def || !def.equipment) continue;
      if (!str(it.tag).trim() && !str(it.desc).trim()) continue;
      eq.push({ it, def, x: +it.x || 0 });
    }
    eq.sort((a, b) => a.x - b.x || str(a.it.tag).localeCompare(str(b.it.tag)));
    const groups = [];
    for (const e of eq) {
      const g = groups[groups.length - 1];
      const st = splitTag(e.it.tag);
      if (g && g.def.id === e.def.id && st && g.st && st.prefix === g.st.prefix && e.x - g.lastX < 260) {
        g.members.push(e);
        g.lastX = e.x;
        continue;
      }
      groups.push({ def: e.def, st, members: [e], lastX: e.x });
    }
    return groups.map(g => {
      const ms = g.members.slice().sort((a, b) => str(a.it.tag).localeCompare(str(b.it.tag), undefined, { numeric: true }));
      let tag = str(ms[0].it.tag).trim();
      if (ms.length > 1 && g.st) tag += '/' + ms.slice(1).map(m => { const s = splitTag(m.it.tag); return s ? s.num + s.suffix : str(m.it.tag); }).join('/');
      const descs = Array.from(new Set(ms.map(m => up(m.it.desc).trim()).filter(Boolean)));
      let desc;
      if (descs.length === 1) desc = descs[0];
      else if (descs.length > 1) desc = descs.join(' / ');
      else desc = ms.length > 1 ? plural(g.def.legend || g.def.name) : up(g.def.legend || g.def.name);
      const x = ms.reduce((a, m) => a + m.x, 0) / ms.length;
      return { tag: up(tag), desc, x };
    });
  }

  function drawHeader(g, box, fr, groups) {
    if (!groups.length) return;
    const blk = S('g', { class: 'sheet-equipment-header', 'data-role': 'equipment-header', fill: INK, stroke: 'none' });
    g.appendChild(blk);
    const hk0 = headerScale(fr);
    const minX = box.x + 10 * hk0, maxX = box.x + box.w - 10 * hk0;
    let hk = hk0, lefts = null, widths = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const tagS = 12 * hk, descS = 8 * hk, gap = 22 * hk;
      widths = groups.map(gr => Math.max(tw(gr.tag, tagS, true), Math.min(tw(gr.desc, descS), 220 * hk)) + 4);
      lefts = groups.map((gr, i) => gr.x - widths[i] / 2);
      for (let i = 0; i < lefts.length; i++) lefts[i] = Math.max(lefts[i], i ? lefts[i - 1] + widths[i - 1] + gap : minX);
      const n = lefts.length - 1;
      if (lefts[n] + widths[n] > maxX) {
        lefts[n] = maxX - widths[n];
        for (let i = n - 1; i >= 0; i--) lefts[i] = Math.min(lefts[i], lefts[i + 1] - gap - widths[i]);
      }
      if (lefts[0] >= minX - 0.5 || hk < 0.45) break;
      const total = widths.reduce((a, b) => a + b, 0) + gap * n;
      hk = hk * Math.max(0.6, Math.min(0.95, (maxX - minX) / total));
    }
    const tagS = 12 * hk, descS = 8 * hk;
    const ty = box.y + 10 * hk0 + tagS;
    groups.forEach((gr, i) => {
      const cx = Math.max(minX, lefts[i]) + widths[i] / 2;
      const t = fit(gr.tag, tagS, widths[i] + 8, true, 0.8);
      text(blk, cx, ty, t.t, { size: t.size, bold: true, anchor: 'middle', fill: INK });
      const ulw = Math.min(tw(t.t, t.size, true), widths[i] + 8);
      blk.appendChild(S('line', { x1: cx - ulw / 2, y1: ty + 2.4 * hk, x2: cx + ulw / 2, y2: ty + 2.4 * hk, stroke: INK, 'stroke-width': 0.8 }));
      if (gr.desc) fitText(blk, cx, ty + 2.4 * hk + 3 * hk + descS, gr.desc, Math.max(widths[i], 40) + 8, { size: descS, anchor: 'middle', fill: INK, minRatio: 0.85 });
    });
  }

  /* ================================================================================================================
   * render / attach
   * ============================================================================================================== */

  /** Render the sheet into layerG (cleared first). opts: {shadow=true, paper=true, export=false}. */
  function render(doc, layerG, opts = {}) {
    if (!layerG) return null;
    opts = Object.assign({ shadow: true, paper: true }, opts);
    const sh = sheetOf(doc);
    while (layerG.firstChild) layerG.removeChild(layerG.firstChild);
    const root = S('g', { class: 'pid-sheet', 'font-family': FONT, color: INK });
    layerG.appendChild(root);
    drawPaper(root, sh, opts);
    const L = layout(doc);
    const ink = S('g', { class: 'sheet-ink', 'pointer-events': 'none', 'stroke-linecap': 'butt' });
    root.appendChild(ink);
    const safe = (name, fn) => { try { fn(); } catch (e) { console.error(`[PID.Sheet] ${name} failed:`, e); } };
    safe('frame', () => drawFrame(ink, sh, L));
    if (L.header) safe('equipment header', () => drawHeader(ink, L.header, L.frame, headerData(doc)));
    if (L.legend) safe('legend', () => drawLegend(ink, doc, L.legend, L.k, legendData(doc)));
    if (L.revisions) safe('revision table', () => drawRevisions(ink, sh, L.revisions, L.k));
    if (L.titleBlock) safe('title block', () => (templateOf(sh) ? drawTemplate(ink, sh, templateOf(sh), L.titleBlock, L.mm) : drawTitleBlock(ink, sh, L.titleBlock, L.k)));
    return root;
  }

  /** Signature of everything the sheet graphics depend on (skips needless re-renders while items are dragged). */
  function signature(doc) {
    const sh = sheetOf(doc);
    const parts = [JSON.stringify(sh)];
    if (sh.showLegend) {
      parts.push(legendData(doc).map(s => s.title + ':' + s.rows.map(r => `${r.kind}|${r.type || (r.def && r.def.id) || ''}|${r.def && r.def.updatedAt || ''}|${r.label}`).join(',')).join(';'));
    }
    if (sh.showEquipmentHeader) parts.push(headerData(doc).map(g => `${g.tag}|${g.desc}|${Math.round(g.x)}`).join(';'));
    return parts.join('\n');
  }

  const attached = new WeakMap(); // layerG -> controller

  /** Render now and keep in sync with doc changes (debounced to one render per animation frame). */
  function attach(layerG, doc) {
    const prev = attached.get(layerG);
    if (prev) prev.detach();
    let sig = null, raf = 0, dead = false;
    const raf_ = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : fn => setTimeout(fn, 16);
    const caf_ = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout;
    const now = (force) => {
      raf = 0;
      if (dead) return;
      const s = signature(doc);
      if (!force && s === sig) return;
      sig = s;
      render(doc, layerG, { shadow: true });
      if (PID.bus) PID.bus.emit('sheet:render', { layer: layerG });
    };
    const schedule = () => { if (!raf && !dead) raf = raf_(() => now(false)); };
    const offs = [];
    offs.push(doc.on('change', e => {
      const kind = e && e.kind;
      if (kind === 'sheet' || kind === 'settings' || kind === 'reset') { schedule(); return; }
      const sh = sheetOf(doc);
      if (sh.showLegend || sh.showEquipmentHeader) schedule();
    }));
    if (PID.bus) offs.push(PID.bus.on('library:change', () => { const sh = sheetOf(doc); if (sh.showLegend || sh.showEquipmentHeader) { sig = null; schedule(); } }));
    now(true);
    const ctl = {
      layer: layerG, doc,
      render: () => now(true),
      detach() {
        dead = true;
        if (raf) caf_(raf);
        offs.forEach(off => { try { off(); } catch (e) { /* ignore */ } });
        if (attached.get(layerG) === ctl) attached.delete(layerG);
      },
    };
    attached.set(layerG, ctl);
    return ctl;
  }

  /* ================================================================================================================
   * Block items
   * ============================================================================================================== */

  const EQT_BASE = [['SERVICE', 'service'], ['DATA', 'data'], ['DESIGN PRESSURE', 'designPressure'], ['DESIGN TEMP.', 'designTemp'], ['MOC', 'material']];

  function equipmentList(doc, item) {
    // props.tags: null/absent = all equipment; an array (even empty, as Properties writes when nothing is ticked)
    // lists only those tags
    const only = item.props && Array.isArray(item.props.tags)
      ? new Set(item.props.tags.map(t => up(t).trim())) : null;
    const list = [];
    for (const it of (doc && doc.items) || []) {
      if (!it || it.type !== 'component') continue;
      const def = symbolDef(doc, it);
      if (!def || !def.equipment) continue;
      if (only && !only.has(up(it.tag).trim())) continue;
      list.push({ it, def });
    }
    list.sort((a, b) => str(a.it.tag).localeCompare(str(b.it.tag), undefined, { numeric: true }));
    return list;
  }

  /** Construction type for the equipment table: the item's own Type, else read from the drawing
   *  (limpet / internal coil, jacket, shell & tube or plate exchanger). */
  function eqTypeText(it, def) {
    const p = it.props || {};
    if (str(p.eqType).trim()) return up(p.eqType).trim();
    const field = k => (def.fields || []).find(f => f.key === k);
    const val = k => (p[k] !== undefined ? p[k] : (field(k) || {}).default);
    if (field('coil') && val('coil') === 'limpet') return 'LIMPET';
    if (field('coil') && val('coil') === 'internal') return val('jacket') ? 'JACKETED + COIL' : 'INTERNAL COIL';
    if (field('jacket') && val('jacket')) return 'JACKETED';
    const id = str(def.id);
    if (/^hx\.(shelltube|utube|singlepass|condenser|kettle)$/.test(id)) return 'S & T';
    if (id === 'hx.plate') return 'PHE';
    return '';
  }

  function renderEquipmentTable(item, doc) {
    const x0 = +item.x || 0, y0 = +item.y || 0;
    const g = S('g', { class: 'block-equipment-table', 'font-family': FONT });
    const eq = equipmentList(doc, item);
    // CAPACITY row only when a listed item has one (vessels, reactors, filters, tanks)
    const capOf = it => (PID.Model && PID.Model.capacityOf ? PID.Model.capacityOf(it) : null);
    let EQT_ROWS = eq.some(({ it }) => capOf(it) !== null)
      ? EQT_BASE.slice(0, 2).concat([['CAPACITY', 'capacity']], EQT_BASE.slice(2)) : EQT_BASE;
    // TYPE row (JACKETED / LIMPET / S&T…) only when a listed item has one
    if (eq.some(({ it, def }) => eqTypeText(it, def))) EQT_ROWS = EQT_ROWS.concat([['TYPE', 'eqType']]);
    const CELL = 8, LAB = 7.5, TAG = 12, LH = 10.5, PAD = 5;
    const labW = Math.max(...EQT_ROWS.map(r => tw(r[0], LAB))) + 2 * PAD + 6;
    const cols = eq.map(({ it, def }) => {
      const p = it.props || {};
      const vals = {
        service: up(p.service || it.desc || def.name),
        data: str(p.data),
        designPressure: str(p.designPressure),
        designTemp: str(p.designTemp),
        material: PID.Model && PID.Model.mocText ? PID.Model.mocText(it) : up(p.material),
        capacity: capOf(it) !== null ? PID.Model.fmtCapacity(capOf(it)) : '',
        eqType: eqTypeText(it, def),
      };
      return { tag: up(it.tag) || '—', vals };
    });
    // column widths: natural content width, 90..220, or an even split of item.w
    let colWs;
    const natural = cols.map(c => {
      let w = tw(c.tag, TAG) + 2 * PAD;
      for (const [, key] of EQT_ROWS) for (const ln of str(c.vals[key]).split(/\r?\n/)) w = Math.max(w, tw(ln, CELL) + 2 * PAD);
      return clamp(w, 90, 220);
    });
    if (+item.w > labW + 40 && cols.length) {
      const each = (+item.w - labW) / cols.length;
      colWs = cols.map(() => Math.max(40, each));
    } else colWs = cols.length ? natural : [160];
    const totalW = labW + colWs.reduce((a, b) => a + b, 0);
    // rows: wrap every cell to its column
    const wrapped = cols.map((c, ci) => {
      const o = {};
      for (const [, key] of EQT_ROWS) o[key] = wrap(c.vals[key], CELL, colWs[ci] - 2 * PAD, false).filter((l, i, a) => l || a.length === 1);
      return o;
    });
    const rowHs = EQT_ROWS.map(([, key]) => {
      const n = Math.max(1, ...wrapped.map(w => (w[key].length && w[key].join('') ? w[key].length : 1)));
      return n * LH + 6;
    });
    const titleH = str(item.title).trim() ? 20 : 0;
    const headH = 20;
    const totalH = titleH + headH + rowHs.reduce((a, b) => a + b, 0);
    const ruling = S('g', { stroke: 'currentColor', fill: 'none' });
    const txt = S('g', { fill: 'currentColor', stroke: 'none' });
    g.append(S('rect', { class: 'block-bg', x: x0, y: y0, width: totalW, height: totalH, fill: PAPER, stroke: 'none' }), ruling, txt);
    let y = y0;
    if (titleH) {
      fitText(txt, x0 + totalW / 2, y + titleH / 2 + 10 * 0.36, up(item.title), totalW - 2 * PAD, { size: 10, bold: true, anchor: 'middle' });
      y += titleH;
      hline(ruling, x0, x0 + totalW, y, 0.75);
    }
    // header: tags
    let cx = x0 + labW;
    if (!cols.length) {
      const filtered = !!(item.props && Array.isArray(item.props.tags));
      text(txt, cx + colWs[0] / 2, y + headH / 2 + 8 * 0.36, filtered ? 'NO EQUIPMENT SELECTED' : 'NO EQUIPMENT ON DRAWING', { size: 7.5, italic: true, anchor: 'middle' });
    }
    cols.forEach((c, i) => {
      fitText(txt, cx + colWs[i] / 2, y + headH / 2 + TAG * 0.36, c.tag, colWs[i] - 2 * PAD, { size: TAG, anchor: 'middle' });
      cx += colWs[i];
    });
    y += headH;
    hline(ruling, x0, x0 + totalW, y, 0.75);
    EQT_ROWS.forEach(([label, key], ri) => {
      const h = rowHs[ri];
      fitText(txt, x0 + PAD, y + 3 + LH * 0.72, label, labW - 2 * PAD, { size: LAB });
      let xx = x0 + labW;
      wrapped.forEach((w, ci) => {
        w[key].forEach((ln, li) => text(txt, xx + PAD, y + 3 + LH * (li + 0.72), ln, { size: CELL }));
        xx += colWs[ci];
      });
      y += h;
      if (ri < EQT_ROWS.length - 1) hline(ruling, x0, x0 + totalW, y, 0.5);
    });
    // vertical rulings
    let vx = x0 + labW;
    vline(ruling, vx, y0 + titleH, y0 + totalH, 0.75);
    colWs.slice(0, -1).forEach(w => { vx += w; vline(ruling, vx, y0 + titleH, y0 + totalH, 0.5); });
    rect(ruling, { x: x0, y: y0, w: totalW, h: totalH }, 1);
    g.appendChild(S('rect', { class: 'hit', x: x0, y: y0, width: totalW, height: totalH, fill: 'transparent', stroke: 'none' }));
    return g;
  }

  function renderNote(item) {
    const x0 = +item.x || 0, y0 = +item.y || 0;
    const w = Math.max(60, +item.w || 260);
    const g = S('g', { class: 'block-note', 'font-family': FONT });
    const PAD = 8, TS = 10, FS = 9, LH = 12.5;
    const title = up(str(item.title).trim() || 'NOTES');
    const lines = wrap(str(item.text), FS, w - 2 * PAD, false);
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    const headH = 22;
    const h = headH + (lines.length ? lines.length * LH + 10 : 10);
    const ruling = S('g', { stroke: 'currentColor', fill: 'none' });
    const txt = S('g', { fill: 'currentColor', stroke: 'none' });
    g.append(S('rect', { class: 'block-bg', x: x0, y: y0, width: w, height: h, fill: PAPER, stroke: 'none' }), ruling, txt);
    fitText(txt, x0 + PAD, y0 + headH / 2 + TS * 0.36, title, w - 2 * PAD, { size: TS, bold: true });
    hline(ruling, x0, x0 + w, y0 + headH, 0.75);
    lines.forEach((ln, i) => text(txt, x0 + PAD, y0 + headH + 5 + LH * (i + 0.75), ln, { size: FS }));
    rect(ruling, { x: x0, y: y0, w, h }, 1);
    g.appendChild(S('rect', { class: 'hit', x: x0, y: y0, width: w, height: h, fill: 'transparent', stroke: 'none' }));
    return g;
  }

  /** Block item content (Render wraps it in the item group). */
  function renderBlock(item, doc) {
    if (!item) return null;
    doc = doc || (PID.app && PID.app.doc);
    if (item.kind === 'equipmentTable') return renderEquipmentTable(item, doc);
    return renderNote(item);
  }

  PID.Sheet = { render, attach, drawTemplate, drawRevisions, templateLayout, renderBlock, frame, layout, isaMeaning, legendData, headerData };
})(window.PID);
