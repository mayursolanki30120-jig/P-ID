/* P&ID Designer — docs.js
 * PID.Docs: the "Documents" workspace. Generates the engineering document package from the drawing (js/docs-gen.js),
 * shows every document as printable paper in a modal, lets the user edit any cell inline (stored in the project under
 * doc.settings.docs: one undo step per edit), and prints / saves as PDF, exports real .xlsx (js/docs-xlsx.js) and CSV.
 *
 *   init()                      register icons, commands (docs.*), paper CSS
 *   open(typeId?)               open the Documents workspace on a document ('register', 'equipment', 'instruments',
 *                               'instDatasheets', 'loops', 'valves', 'lines', 'tieins', 'hazop')
 *   menuItems(cmd)              items of the 'Documents' menu (app.js)
 *   paperHTML(typeId, opts)     static HTML of one document (print / tests)
 *   printHTML(typeIds)          complete print document (title blocks, @page sizes, page numbers)
 *   print(typeIds?) / exportXLSX(typeIds?) / exportCSV(typeId) / sheetSpec(typeId)
 *   settingsDialog()            package metadata (company, client, numbering prefix, revision, approvals, paper)
 *   enrichHazop()               Claude enrichment of the HAZOP worksheet (needs a key; degrades gracefully)
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const bus = PID.bus;
  const G = () => PID.DocsGen;
  const doc = () => (PID.app && PID.app.doc) || null;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const esc = s => PID.escapeHTML(str(s));
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const safe = (fn, d) => { try { const v = fn(); return v === undefined ? d : v; } catch (e) { console.error('[PID.Docs]', e); return d; } };
  const el = (...a) => UI.el(...a);
  const plural = (n, w) => `${n} ${n === 1 ? w[0] : w[1]}`;

  /* ==============================================================================================================
   * Icons
   * ============================================================================================================ */
  const ICONS = {
    'docs': '<path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><path d="M14 2.5V8h5.5"/><path d="M8 12.5h8M8 16h8M8 9h3"/>',
    'docs-register': '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7.5h8M8 11h8M8 14.5h5"/><path d="M4 18h16"/>',
    'docs-sheet': '<rect x="4.5" y="2.5" width="15" height="19" rx="1.5"/><path d="M4.5 7h15M10 7v14.5M4.5 11.5h15M4.5 16h15"/>',
    'docs-loop': '<circle cx="6" cy="7" r="3"/><circle cx="18" cy="7" r="3"/><path d="M9 7h6"/><path d="M18 10v4.5a2 2 0 0 1-2 2H8.5"/><path d="M11 14l-2.5 2.5L11 19"/><path d="M6 10v9"/>',
    'docs-hazop': '<path d="M12 3l8 3v5.5c0 4.6-3.3 8.4-8 9.5-4.7-1.1-8-4.9-8-9.5V6z"/><path d="M12 8.5v4.5M12 16.3h.01"/>',
    'vessel': '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M7 9h10M7 15h10"/>',
    'instrument': '<circle cx="12" cy="12" r="8"/><path d="M4 12h16"/>',
    'valve': '<path d="M3 7v10l9-5zM21 7v10l-9-5z"/><path d="M12 12V5M9 5h6"/>',
    'link': '<path d="M10 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    'sheet-xlsx': '<path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><path d="M14 2.5V8h5.5"/><path d="M8.5 12l5 6M13.5 12l-5 6"/>',
    'sparkles': '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  };
  function registerIcons() {
    if (!UI.registerIcon) return;
    for (const k in ICONS) if (!(UI.hasIcon && UI.hasIcon(k))) UI.registerIcon(k, ICONS[k]);
  }
  const ic = (name, size) => el('span', { class: 'dx-ic', 'aria-hidden': 'true', html: UI.icon(name, size || 14) });

  /* ==============================================================================================================
   * Paper CSS — shared by the on-screen preview and the print document (the paper is always black on white)
   * ============================================================================================================ */
  const DOC_CSS = `
.dx-doc { font-family: Arial, Helvetica, "Liberation Sans", sans-serif; color: #000; font-size: 8.4pt; line-height: 1.28; }
.dx-doc .sym-thumb { color: #000; }
.dx-doc *, .dx-doc *::before, .dx-doc *::after { box-sizing: border-box; }
.dx-page { position: relative; background: #fff; color: #000; padding: 9mm 9mm 8mm; --sym-paper: #fff; --paper: #fff; --ink: #000; --text: #000; color-scheme: light; }
.dx-page.port { width: 210mm; min-height: 297mm; }
.dx-page.land { width: 297mm; min-height: 210mm; }
.dx-page.flow { min-height: 0; }
.dx-doc table { border-collapse: collapse; width: 100%; }
.dx-mono { font-family: Consolas, "Cascadia Mono", "Courier New", monospace; font-size: 0.97em; letter-spacing: -0.01em; }
.dx-b { font-weight: 700; }
.dx-c { text-align: center; }
.dx-v { white-space: pre-wrap; overflow-wrap: break-word; word-break: normal; min-height: 1.2em; }
.dx-grid td { overflow-wrap: break-word; }

/* title block */
.dx-tb { border: 1.4px solid #000; margin-bottom: 3mm; table-layout: fixed; }
.dx-tb td { border: 0.8px solid #000; padding: 1.2mm 2mm; vertical-align: middle; }
.dx-tb .dx-tb-co { width: 27%; }
.dx-tb .dx-tb-title { text-align: center; }
.dx-tb .dx-tb-meta { width: 31%; padding: 0; }
.dx-co { font-size: 11pt; font-weight: 700; letter-spacing: 0.02em; text-transform: uppercase; }
.dx-mark { display: inline-block; width: 7mm; height: 7mm; margin-right: 2mm; vertical-align: middle; border: 1.6px solid #000; border-radius: 1.2mm; position: relative; }
.dx-mark::before { content: ""; position: absolute; left: 1.1mm; right: 1.1mm; top: 50%; border-top: 1.4px solid #000; }
.dx-mark::after { content: ""; position: absolute; top: 1.1mm; bottom: 1.1mm; left: 50%; border-left: 1.4px solid #000; }
.dx-proj { font-size: 8pt; margin-top: 1mm; }
.dx-small { font-size: 7pt; color: #333; }
.dx-title { font-size: 13.5pt; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.dx-sub { font-size: 9pt; margin-top: 1mm; font-weight: 700; }
.dx-sub2 { font-size: 7.6pt; margin-top: 0.6mm; color: #222; }
.dx-meta { width: 100%; height: 100%; table-layout: fixed; border: 0 !important; }
.dx-meta td { border: 0; border-bottom: 0.6px solid #000; border-left: 0.6px solid #000; padding: 0.8mm 1.6mm; }
.dx-meta tr td:first-child { border-left: 0; }
.dx-meta tr:last-child td { border-bottom: 0; }
.dx-k { display: block; font-size: 6pt; text-transform: uppercase; letter-spacing: 0.05em; color: #444; }
.dx-mv { display: block; font-size: 8.6pt; font-weight: 700; min-height: 1.1em; }

/* grid tables */
.dx-grid { table-layout: fixed; }
.dx-grid > thead > tr.dx-cols > th { border: 0.8px solid #000; background: #e4e9f1; font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; padding: 1.2mm 1.2mm; text-align: center; vertical-align: middle; }
.dx-grid > tbody > tr > td { border: 0.6px solid #000; padding: 0.9mm 1.2mm; vertical-align: top; }
.dx-grid > tbody > tr { break-inside: avoid; page-break-inside: avoid; }
.dx-grid > tbody > tr:nth-child(even):not(.dx-node) > td { background: #f7f8fa; }
.dx-rep-cell { padding: 0 !important; border: 0 !important; background: none !important; font-weight: 400 !important; text-transform: none !important; letter-spacing: 0 !important; text-align: left !important; }
.dx-grid tr.dx-node > td { background: #dfe6f2; border: 0.8px solid #000; padding: 1.4mm 2mm; }
.dx-node-t { font-weight: 700; font-size: 8.6pt; }
.dx-node-i { font-size: 7.6pt; margin-top: 0.5mm; font-style: italic; }
.dx-grid td.dx-risk-low { background: #c9ecd3 !important; font-weight: 700; }
.dx-grid td.dx-risk-med { background: #fde8a6 !important; font-weight: 700; }
.dx-grid td.dx-risk-high { background: #f9c2c2 !important; font-weight: 700; }
.dx-empty td { text-align: center; color: #555; padding: 6mm !important; font-style: italic; }

/* forms */
.dx-sec { margin-top: 2.6mm; break-inside: avoid; }
.dx-sec-h { background: #1f2937; color: #fff; font-weight: 700; font-size: 7.6pt; letter-spacing: 0.08em; text-transform: uppercase; padding: 1mm 2mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.dx-kv { table-layout: fixed; }
.dx-kv th { width: 19%; text-align: left; font-weight: 400; font-size: 7.4pt; color: #222; background: #f2f4f7; border: 0.6px solid #000; padding: 0.9mm 1.6mm; vertical-align: top; }
.dx-kv td { width: 31%; border: 0.6px solid #000; padding: 0.9mm 1.6mm; vertical-align: top; font-weight: 700; }
.dx-kv.three th { width: 11%; } .dx-kv.three td { width: 22.3%; }
.dx-notes { border: 0.6px solid #000; padding: 1.6mm 2mm; min-height: 14mm; }
.dx-sec .dx-grid { margin-top: 0; }
.dx-sec .dx-grid > thead > tr.dx-cols > th { background: #eef1f6; }
.dx-diagram { border: 0.8px solid #000; padding: 2mm 2mm 0; margin-top: 2.6mm; }
.dx-diagram svg { display: block; width: 100%; height: auto; max-height: 92mm; }

/* register / cover */
.dx-cover { border: 1.6px solid #000; padding: 12mm 12mm 10mm; margin-bottom: 6mm; text-align: center; }
.dx-cover .dx-co { font-size: 15pt; }
.dx-cover-k { font-size: 8pt; text-transform: uppercase; letter-spacing: 0.18em; margin-top: 10mm; }
.dx-cover-t { font-size: 20pt; font-weight: 700; letter-spacing: 0.06em; margin-top: 3mm; text-transform: uppercase; }
.dx-cover-p { font-size: 12pt; margin-top: 4mm; font-weight: 700; }
.dx-cover .dx-kv { margin: 9mm auto 0; width: 88%; text-align: left; }
.dx-revs { margin-top: 5mm; }

/* footer */
.dx-foot { margin-top: 3mm; border: 1.2px solid #000; table-layout: fixed; }
.dx-foot td { border: 0.6px solid #000; padding: 0.7mm 1.6mm; font-size: 7.4pt; vertical-align: top; }
.dx-foot .dx-k { font-size: 5.6pt; }
.dx-foot .dx-fnote { font-size: 6.4pt; color: #333; }
.dx-legend { display: flex; gap: 6mm; margin-top: 3mm; align-items: flex-start; break-inside: avoid; }
.dx-matrix { width: auto !important; table-layout: fixed; }
.dx-matrix td, .dx-matrix th { border: 0.6px solid #000; width: 7mm; height: 5.4mm; text-align: center; font-size: 7pt; padding: 0; }
.dx-matrix th { background: #f2f4f7; font-weight: 700; }
.dx-scale { font-size: 7pt; }
.dx-scale b { display: inline-block; width: 4mm; }
`;
  const PRINT_CSS = paper => {
    const size = paper === 'Letter' ? 'Letter' : paper === 'A3' ? 'A3' : 'A4';
    return `
@page { size: ${size} portrait; margin: 8mm 8mm 10mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7pt Arial, sans-serif; } }
@page land { size: ${size} landscape; margin: 8mm 8mm 10mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7pt Arial, sans-serif; } }
html, body { margin: 0; padding: 0; background: #fff; }
.dx-page { width: auto !important; min-height: 0 !important; padding: 0 !important; break-after: page; page-break-after: always; }
.dx-page:last-child { break-after: auto; page-break-after: auto; }
.dx-page.land { page: land; }
.dx-page.port { page: auto; }
.dx-diagram svg { max-height: 70mm; }
.dx-page.land .dx-tb { margin-bottom: 2mm; }
.dx-page.land .dx-sec { margin-top: 1.8mm; }
.dx-grid > tbody > tr > td { padding-top: 0.6mm; padding-bottom: 0.6mm; }
* { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
@media screen { body { background: #e5e7eb; } .dx-page { margin: 12px auto; padding: 9mm !important; box-shadow: 0 2px 10px rgba(0,0,0,.25); } .dx-page.land { width: 297mm !important; } .dx-page.port { width: 210mm !important; } }
`;
  };
  function injectCSS() {
    if (document.getElementById('dx-paper-css')) return;
    const s = document.createElement('style');
    s.id = 'dx-paper-css';
    s.textContent = DOC_CSS;
    document.head.appendChild(s);
  }

  /* ==============================================================================================================
   * Store mutations (one commit = one undo step)
   * ============================================================================================================ */
  function mutate(label, fn) {
    const d = doc();
    if (!d || !G()) return false;
    const st = G().store(d);
    if (fn(st) === false) return false;
    clean(st);
    d.setSettings({ docs: st });
    return d.commit(label);
  }
  function clean(st) {
    for (const t in st.edits) {
      for (const r in st.edits[t]) if (!Object.keys(st.edits[t][r]).length) delete st.edits[t][r];
      if (!Object.keys(st.edits[t]).length) delete st.edits[t];
    }
    for (const t in st.extra) if (!st.extra[t].length) delete st.extra[t];
    for (const t in st.hidden) if (!st.hidden[t].length) delete st.hidden[t];
  }
  const typeShort = id => { const t = G() && G().typeById(id); return t ? t.short.toLowerCase() : 'document'; };

  /** Set / clear one stored value. `auto` is the generated value: storing it again removes the edit. */
  function setEdit(st, typeId, rowKey, col, value, auto) {
    const ex = (st.extra[typeId] || []).find(x => x.key === rowKey);
    if (ex) { ex.cells[col] = value; return; }
    const E = (st.edits[typeId] = st.edits[typeId] || {});
    const R = (E[rowKey] = E[rowKey] || {});
    if (auto !== undefined && value === str(auto)) delete R[col]; else R[col] = value;
  }

  function editCount(st, typeId) {
    let n = 0;
    const E = st.edits[typeId] || {};
    for (const r in E) n += Object.keys(E[r]).length;
    return n + (st.extra[typeId] || []).length + (st.hidden[typeId] || []).length;
  }

  /* ==============================================================================================================
   * Paper rendering (HTML strings; `ed` = editable on screen)
   * ============================================================================================================ */

  const RISK_CLS = { low: 'dx-risk-low', med: 'dx-risk-med', high: 'dx-risk-high' };
  const ROWS_PER_PAGE = { hazop: 7, register: 24, lines: 20, instruments: 22, valves: 22, tieins: 20 };

  /** Attribute string of an editable cell. */
  function eAttr(o, scope, row, col, edited) {
    if (!o.ed) return '';
    return ` data-s="${scope}" data-r="${esc(row)}" data-c="${esc(col)}" tabindex="-1"${edited ? ' data-edited="1"' : ''}`;
  }
  const cellText = v => esc(str(v));

  function titleBlock(m, info, sub, sub2, sheetText) {
    const company = m.company || 'Company';
    const metaRow = (a, b) => `<tr>${a}${b || ''}</tr>`;
    const kv = (k, v, cls, span) => `<td${span ? ` colspan="${span}"` : ''}><span class="dx-k">${esc(k)}</span><span class="dx-mv ${cls || ''}">${esc(v) || '&nbsp;'}</span></td>`;
    return `<table class="dx-tb"><tr>
      <td class="dx-tb-co"><div class="dx-co"><span class="dx-mark"></span>${esc(company)}</div>
        <div class="dx-proj"><b>${esc(m.project || 'Project')}</b>${m.projectNo ? ` · ${esc(m.projectNo)}` : ''}</div>
        <div class="dx-small">${m.client ? `Client: ${esc(m.client)}` : ''}${m.client && m.unit ? ' · ' : ''}${m.unit ? esc(m.unit) : ''}</div></td>
      <td class="dx-tb-title"><div class="dx-title">${esc(info.title)}</div>${sub ? `<div class="dx-sub">${esc(sub)}</div>` : ''}${sub2 ? `<div class="dx-sub2">${esc(sub2)}</div>` : ''}</td>
      <td class="dx-tb-meta"><table class="dx-meta">
        ${metaRow(kv('Document no.', info.docNo, 'dx-mono', 2))}
        ${metaRow(kv('Revision', info.rev), kv('Date', info.date))}
        ${metaRow(kv('Status', info.status), kv('Sheet', sheetText || ''))}
      </table></td></tr></table>`;
  }

  function footer(m, info, ctx) {
    const dw = ctx && ctx.sheetList ? ctx.sheetList.map(s => s.dwg).filter(Boolean).join(', ') : m.drawingNo;
    const k = (a, b, cls) => `<td${cls ? ` class="${cls}"` : ''}><span class="dx-k">${esc(a)}</span>${esc(b) || '&nbsp;'}</td>`;
    return `<table class="dx-foot"><tr>
      ${k('Rev', info.rev)}${k('Date', info.date)}${k('Status', STATUS_TEXT[info.status] || info.status)}
      ${k('Prepared', m.preparedBy)}${k('Checked', m.checkedBy)}${k('Approved', m.approvedBy)}
      <td colspan="3" class="dx-fnote"><span class="dx-k">Source</span>Generated from P&amp;ID ${esc(dw || '—')} by P&amp;ID Designer. ${info.remarks ? esc(info.remarks) + '. ' : ''}Verify against the current drawing before use.</td>
    </tr></table>`;
  }
  const STATUS_TEXT = { IFR: 'IFR — Issued for review', IFA: 'IFA — Issued for approval', IFD: 'IFD — Issued for design', IFC: 'IFC — Issued for construction', AB: 'As built', PRE: 'Preliminary' };
  const STATUS_OPTS = ['PRE', 'IFR', 'IFA', 'IFD', 'IFC', 'AB'];

  function colgroup(cols) {
    const tot = cols.reduce((s, c) => s + (+c.w || 6), 0) || 1;
    return `<colgroup>${cols.map(c => `<col style="width:${(((+c.w || 6) / tot) * 100).toFixed(2)}%">`).join('')}</colgroup>`;
  }
  function tdClass(c, extra) {
    return [c.mono ? 'dx-mono' : '', c.bold ? 'dx-b' : '', c.center ? 'dx-c' : '', extra || ''].filter(Boolean).join(' ');
  }

  /** Rows visible in a document (filter + hidden flags). */
  function visibleRows(model, o) {
    const q = str(o.filter).trim().toLowerCase();
    const rows = model.rows.filter(r => o.showHidden || !r.hidden);
    if (!q) return rows;
    const hit = r => Object.values(r.cells).some(v => str(v).toLowerCase().indexOf(q) >= 0);
    const groupsHit = new Set(rows.filter(r => r.kind !== 'group' && hit(r)).map(r => r.group));
    return rows.filter(r => (r.kind === 'group' ? groupsHit.has(r.key) || hit(r) : hit(r) || (r.group && hit(rows.find(g => g.key === r.group) || { cells: {} }))));
  }

  function tablePage(model, o) {
    const t = model.type, m = model.meta, info = model.info;
    const cols = model.columns;
    const N = cols.length;
    const rows = visibleRows(model, o);
    const body = [];
    for (const r of rows) {
      const rowAttr = o.ed ? ` data-row="${esc(r.key)}"${r.hidden ? ' data-hidden="1"' : ''}${r.user ? ' data-user="1"' : ''}${r.src === 'claude' ? ' data-ai="1"' : ''}` : '';
      if (r.kind === 'group') {
        body.push(`<tr class="dx-node"${rowAttr}><td colspan="${N}"><div class="dx-node-t dx-v"${eAttr(o, 't', r.key, 'title', r.edited.title)}>${cellText(r.cells.title)}</div>` +
          `<div class="dx-node-i dx-v"${eAttr(o, 't', r.key, 'intent', r.edited.intent)}>${cellText(r.cells.intent)}</div></td></tr>`);
        continue;
      }
      const tds = cols.map(c => {
        const v = r.cells[c.key];
        const risk = c.risk ? RISK_CLS[G().riskClass(v)] || '' : '';
        const editable = !c.noEdit && !c.risk;
        const aiMark = o.ed && o.aiKeys && o.aiKeys.has(r.key) && c === cols[0] ? '<span class="dx-ai-mark" title="Enriched by Claude">AI</span>' : '';
        return `<td class="${tdClass(c, risk)}"><div class="dx-v"${editable ? eAttr(o, 't', r.key, c.key, r.edited[c.key]) : ''}>${cellText(v)}</div>${aiMark}</td>`;
      }).join('');
      body.push(`<tr${rowAttr}>${tds}</tr>`);
    }
    if (!rows.length) body.push(`<tr class="dx-empty"><td colspan="${N}">${esc(o.filter ? 'No rows match the filter.' : EMPTY_TEXT[t.id] || 'Nothing on the drawing for this document yet.')}</td></tr>`);
    const count = model.stats.count;
    const pages = Math.max(1, Math.ceil(count / (ROWS_PER_PAGE[t.id] || 22)));
    const subtitle = t.id === 'hazop' ? 'Guide words: NO · MORE · LESS · REVERSE · OTHER THAN' : `${plural(count, t.noun || ['item', 'items'])}`;
    const head = titleBlock(m, info, subtitle, m.unit ? `${m.unit}` : '', pages > 1 ? `est. ${pages} pages` : '1 of 1');
    const legend = t.id === 'hazop' ? riskLegend() : '';
    return `<section class="dx-page ${t.orient === 'landscape' ? 'land' : 'port'} flow" data-doc="${t.id}">
      <table class="dx-grid">${colgroup(cols)}
        <thead><tr><th colspan="${N}" class="dx-rep-cell">${head}</th></tr>
        <tr class="dx-cols">${cols.map(c => `<th>${esc(c.label)}</th>`).join('')}</tr></thead>
        <tbody>${body.join('')}</tbody>
        <tfoot><tr><td colspan="${N}" class="dx-rep-cell">${legend}${footer(m, info, model.ctx)}</td></tr></tfoot>
      </table></section>`;
  }
  const EMPTY_TEXT = {
    instruments: 'No tagged instruments on the drawing yet.', valves: 'No valves on the drawing yet.', lines: 'No process lines on the drawing yet.',
    tieins: 'No battery-limit connections, off-page connectors or tie-in points on the drawing yet.', hazop: 'No main process lines between equipment yet — draw the process to get HAZOP nodes.',
    equipment: 'No equipment on the drawing yet.', instDatasheets: 'No field instruments on the drawing yet.', loops: 'No instrument loops (two or more tagged items with one loop number) yet.',
  };

  function riskLegend() {
    const cls = v => RISK_CLS[G().riskClass(v)] || '';
    let m = '<table class="dx-matrix"><tr><th>S\\L</th>' + [1, 2, 3, 4, 5].map(l => `<th>${l}</th>`).join('') + '</tr>';
    for (let s = 5; s >= 1; s--) m += `<tr><th>${s}</th>${[1, 2, 3, 4, 5].map(l => `<td class="${cls(s * l)}" style="background:${s * l >= 10 ? '#f9c2c2' : s * l >= 5 ? '#fde8a6' : '#c9ecd3'}">${s * l}</td>`).join('')}</tr>`;
    m += '</table>';
    const S = ['Negligible', 'Minor injury / small loss', 'Lost-time injury / plant damage', 'Serious injury / major release', 'Fatality / major environmental impact'];
    const L = ['Remote (not in plant life)', 'Unlikely (once in plant life)', 'Possible (once in 10 years)', 'Likely (once a year)', 'Frequent (several times a year)'];
    return `<div class="dx-legend">${m}<div class="dx-scale"><b>S</b>Severity: ${S.map((x, i) => `${i + 1} ${esc(x)}`).join(' · ')}<br><b>L</b>Likelihood: ${L.map((x, i) => `${i + 1} ${esc(x)}`).join(' · ')}<br>` +
      '<b>RR</b>Risk rank = S × L: 1–4 low (green) · 5–9 medium, reduce where practicable (amber) · 10–25 high, action required (red)</div></div>';
  }

  function kvTable(fields, o, itemKey, per) {
    per = per || 2;
    const cells = fields.map(f => `<th>${esc(f.label)}</th><td><div class="dx-v"${eAttr(o, 'f', itemKey, f.k, f.edited)}>${cellText(f.v)}</div></td>`);
    const rows = [];
    for (let i = 0; i < cells.length; i += per) {
      let r = cells.slice(i, i + per).join('');
      for (let j = cells.slice(i, i + per).length; j < per; j++) r += '<th></th><td></td>';
      rows.push(`<tr>${r}</tr>`);
    }
    return `<table class="dx-kv${per === 3 ? ' three' : ''}">${rows.join('')}</table>`;
  }
  function subTable(tb, o, itemKey) {
    const N = tb.columns.length;
    const body = tb.rows.length ? tb.rows.map(r => `<tr>${tb.columns.map(c => `<td class="${tdClass(c)}"><div class="dx-v"${eAttr(o, 'f', itemKey, `${tb.k}:${r.key}:${c.key}`, r.edited[c.key])}>${cellText(r.cells[c.key])}</div></td>`).join('')}</tr>`).join('')
      : `<tr class="dx-empty"><td colspan="${N}">None</td></tr>`;
    return `<table class="dx-grid">${colgroup(tb.columns)}<thead><tr class="dx-cols">${tb.columns.map(c => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`;
  }

  function formPages(model, o) {
    const t = model.type, m = model.meta, info = model.info;
    const q = str(o.filter).trim().toLowerCase();
    let items = model.items.filter(it => o.showHidden || !it.hidden);
    if (q) items = items.filter(it => JSON.stringify([it.tag, it.title, it.subtitle, (it.sections || []).map(s => s.fields.map(f => f.v)), (it.fields || []).map(f => f.v)]).toLowerCase().indexOf(q) >= 0);
    const total = model.items.filter(it => !it.hidden).length;
    if (!items.length) {
      return `<section class="dx-page ${t.orient === 'landscape' ? 'land' : 'port'}" data-doc="${t.id}">${titleBlock(m, info, '', '', '—')}
        <table class="dx-grid"><tbody><tr class="dx-empty"><td>${esc(o.filter ? 'No items match the filter.' : EMPTY_TEXT[t.id] || 'Nothing to show.')}</td></tr></tbody></table>${footer(m, info, model.ctx)}</section>`;
    }
    let n = 0;
    return items.map(it => {
      const idx = it.hidden ? '—' : String(++n);
      const bar = o.ed ? `<div class="dx-pagebar" data-item="${esc(it.key)}"${it.hidden ? ' data-hidden="1"' : ''}></div>` : '';
      let body = '';
      if (t.layout === 'loops') {
        body += `<div class="dx-sec"><div class="dx-sec-h">Loop data</div>${kvTable(it.fields, o, it.key, 3)}</div>`;
        body += `<div class="dx-diagram">${safe(() => G().loopSVG(it), '')}</div>`;
        for (const tb of it.tables) body += `<div class="dx-sec"><div class="dx-sec-h">Loop components &amp; wiring</div>${subTable(tb, o, it.key)}</div>`;
      } else {
        for (const s of it.sections) body += `<div class="dx-sec"><div class="dx-sec-h">${esc(s.title)}</div>${kvTable(s.fields, o, it.key, 2)}</div>`;
        for (const tb of it.tables) body += `<div class="dx-sec"><div class="dx-sec-h">${esc(tb.title || 'Table')}</div>${subTable(tb, o, it.key)}</div>`;
      }
      if (it.notes) body += `<div class="dx-sec"><div class="dx-sec-h">${esc(it.notes.label || 'Notes')}</div><div class="dx-notes dx-v"${eAttr(o, 'f', it.key, it.notes.k, it.notes.edited)}>${cellText(it.notes.v)}</div></div>`;
      const sub = `${it.tag ? it.tag + ' — ' : ''}${it.title || ''}`;
      const sub2 = it.subtitle && it.subtitle !== it.title ? it.subtitle : '';
      return `${bar}<section class="dx-page ${t.orient === 'landscape' ? 'land' : 'port'}${it.hidden ? ' dx-excluded' : ''}" data-doc="${t.id}" data-item="${esc(it.key)}">
        ${titleBlock(m, info, sub, sub2, `${idx} of ${total}`)}${body}${footer(m, info, model.ctx)}</section>`;
    }).join('');
  }

  function registerPages(model, o) {
    const m = model.meta, info = model.info, cv = model.cover || { fields: [], revisions: [] };
    const ed = o.ed;
    const fields = cv.fields.map(f => `<tr><th>${esc(f.label)}</th><td colspan="3"><div class="dx-v"${ed ? ` data-s="cv" data-r="cover" data-c="${esc(f.k)}" tabindex="-1"${f.edited ? ' data-edited="1"' : ''}` : ''}>${cellText(f.v)}</div></td></tr>`).join('');
    const revs = (cv.revisions || []).length ? cv.revisions.map(r => `<tr><td class="dx-c dx-b">${esc(r.rev)}</td><td class="dx-c">${esc(r.date)}</td><td>${esc(r.description || r.desc || '')}</td><td class="dx-c">${esc(r.by || r.drawnBy || '')}</td><td class="dx-c">${esc(r.checked || r.chk || '')}</td><td class="dx-c">${esc(r.approved || r.appr || '')}</td></tr>`).join('')
      : `<tr><td class="dx-c dx-b">${esc(info.rev)}</td><td class="dx-c">${esc(info.date)}</td><td>${esc(STATUS_TEXT[info.status] || info.status)}</td><td class="dx-c">${esc(m.preparedBy)}</td><td class="dx-c">${esc(m.checkedBy)}</td><td class="dx-c">${esc(m.approvedBy)}</td></tr>`;
    const cover = `<section class="dx-page port" data-doc="register" data-part="cover">
      ${titleBlock(m, info, 'Cover sheet', '', '1 of 2')}
      <div class="dx-cover"><div class="dx-co"><span class="dx-mark"></span>${esc(m.company || 'Company')}</div>
        <div class="dx-cover-k">Engineering document package</div>
        <div class="dx-cover-t">${esc(m.project || 'Project')}</div>
        <div class="dx-cover-p">${esc(m.unit || '')}</div>
        <table class="dx-kv">${fields}</table></div>
      <div class="dx-sec"><div class="dx-sec-h">Revision history</div>
        <table class="dx-grid dx-revs"><colgroup><col style="width:8%"><col style="width:14%"><col style="width:42%"><col style="width:12%"><col style="width:12%"><col style="width:12%"></colgroup>
        <thead><tr class="dx-cols"><th>Rev</th><th>Date</th><th>Description</th><th>By</th><th>Checked</th><th>Approved</th></tr></thead><tbody>${revs}</tbody></table></div>
      <div class="dx-sec"><div class="dx-sec-h">Notes</div><div class="dx-notes dx-v">All documents in this package are generated from the P&amp;ID and its process data. Values marked "(calc.)" are preliminary estimates; "(typical)" codes and ratings are to be confirmed by the responsible discipline.</div></div>
      ${footer(m, info, model.ctx)}</section>`;
    return cover + tablePage(model, Object.assign({}, o, { filter: '' })).replace('data-doc="register"', 'data-doc="register" data-part="list"');
  }

  /** Static / editable HTML of one document model. */
  function modelHTML(model, o) {
    o = o || {};
    if (!model) return '';
    if (model.type.id === 'register') return registerPages(model, o);
    if (model.type.layout === 'forms' || model.type.layout === 'loops') return formPages(model, o);
    return tablePage(model, o);
  }

  /** Model with live register counts. */
  function buildModel(typeId, d) {
    d = d || doc();
    const model = G().build(typeId, d);
    if (model && typeId === 'register') {
      const st = G().store(d);
      for (const r of model.rows) {
        const t = G().typeById(r.key);
        if (!t) continue;
        const mm = safe(() => G().build(r.key, d, { ctx: model.ctx, store: st }), null);
        if (!mm) continue;
        const n = mm.stats.count;
        if (!r.edited.count) r.cells.count = String(n);
        if (!r.edited.pages) r.cells.pages = String(t.layout === 'forms' || t.layout === 'loops' ? Math.max(1, n) : Math.max(1, Math.ceil(n / (ROWS_PER_PAGE[t.id] || 22))));
      }
    }
    return model;
  }

  function paperHTML(typeId, opts) {
    const model = buildModel(typeId);
    return model ? `<div class="dx-doc">${modelHTML(model, opts || {})}</div>` : '';
  }

  function printHTML(typeIds) {
    const d = doc();
    typeIds = (typeIds && typeIds.length ? typeIds : G().TYPES.map(t => t.id));
    const m = G().meta(d);
    const body = typeIds.map(id => safe(() => modelHTML(buildModel(id), {}), '')).join('');
    const title = typeIds.length === 1 ? `${G().info(typeIds[0], d).docNo} ${G().typeById(typeIds[0]).title}` : `${m.project || 'Project'} — Engineering document package`;
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${DOC_CSS}${PRINT_CSS(m.paper)}</style></head>` +
      `<body><div class="dx-doc">${body}</div></body></html>`;
  }

  /* ==============================================================================================================
   * Print / Save as PDF
   * ============================================================================================================ */
  function print(typeIds) {
    if (!doc() || !G()) return false;
    const html = safe(() => printHTML(typeIds), null);
    if (!html) { UI.toast('The documents could not be prepared for printing', { type: 'error' }); return false; }
    const old = document.getElementById('dx-print-frame');
    if (old) old.remove();
    const frame = el('iframe', { id: 'dx-print-frame', title: 'Print', 'aria-hidden': 'true', style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden' });
    frame.srcdoc = html;
    frame.addEventListener('load', () => {
      setTimeout(() => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) { UI.download(fileBase(typeIds) + '.html', html, 'text/html'); }
      }, 60);
    }, { once: true });
    document.body.appendChild(frame);
    ui.lastPrint = html;
    UI.toast('Choose "Save as PDF" as the printer to make a PDF', { type: 'info', timeout: 3500 });
    return true;
  }

  function fileBase(typeIds) {
    const d = doc();
    const m = G().meta(d);
    if (typeIds && typeIds.length === 1) {
      const i = G().info(typeIds[0], d);
      return `${i.docNo}_Rev${i.rev}_${G().typeById(typeIds[0]).title}`.replace(/[^\w.-]+/g, '_');
    }
    return `${m.prefix || 'DOC'}_Document_package_Rev${m.rev}`.replace(/[^\w.-]+/g, '_');
  }

  /* ==============================================================================================================
   * Excel (.xlsx) and CSV
   * ============================================================================================================ */
  const NUMERIC = /^-?\d+(\.\d+)?$/;
  const xv = (v, s) => {
    const t = str(v);
    return { v: NUMERIC.test(t) && t.length < 12 && !/^0\d/.test(t) ? +t : t, s };
  };
  const rowHeight = (cells, widths) => {
    let lines = 1;
    cells.forEach((c, i) => {
      const t = str(c && typeof c === 'object' ? c.v : c);
      const w = Math.max(4, widths[i] || 10);
      const n = t.split('\n').reduce((s, ln) => s + Math.max(1, Math.ceil(ln.length / (w * 1.05))), 0);
      lines = Math.max(lines, n);
    });
    return lines > 1 ? Math.min(409, 12.6 * lines + 2) : undefined;
  };

  function headerRows(model, nC) {
    const m = model.meta, info = model.info;
    const rows = [], merges = [];
    const last = Math.max(1, nC) - 1;
    rows.push({ cells: [{ v: info.title, s: 'title' }], h: 22 }); merges.push({ r: 0, c: 0, r2: 0, c2: last });
    rows.push([{ v: [m.company, m.project, m.unit].filter(Boolean).join('  ·  '), s: 'subtitle' }]); merges.push({ r: 1, c: 0, r2: 1, c2: last });
    const pairs = [['Document no.', info.docNo], ['Revision', info.rev], ['Date', info.date], ['Status', info.status], ['Client', m.client], ['Project no.', m.projectNo],
      ['Prepared', m.preparedBy], ['Checked', m.checkedBy], ['Approved', m.approvedBy]];
    const per = Math.max(1, Math.floor(nC / 2));
    for (let i = 0; i < pairs.length; i += per) {
      const row = [];
      pairs.slice(i, i + per).forEach(([k, v]) => { row.push({ v: k, s: 'metaLabel' }, xv(v, 'meta')); });
      rows.push(row);
    }
    rows.push([]);
    return { rows, merges };
  }

  function tableSheet(model) {
    const cols = model.columns;
    const nC = cols.length;
    const widths = cols.map(c => Math.max(5, Math.round((+c.w || 6) * 2.2)));
    const { rows, merges } = headerRows(model, nC);
    const headR = rows.length;
    rows.push({ cells: cols.map(c => ({ v: c.label, s: 'head' })), h: 26 });
    for (const r of model.rows) {
      if (r.hidden) continue;
      if (r.kind === 'group') {
        const t = [r.cells.title, r.cells.intent].filter(Boolean).join('\n');
        merges.push({ r: rows.length, c: 0, r2: rows.length, c2: nC - 1 });
        rows.push({ cells: [{ v: t, s: 'group' }].concat(cols.slice(1).map(() => ({ v: '', s: 'group' }))), h: 28 });
        continue;
      }
      const cells = cols.map(c => {
        const v = r.cells[c.key];
        if (c.risk) { const k = G().riskClass(v); return xv(v, k === 'high' ? 'riskHigh' : k === 'med' ? 'riskMed' : k === 'low' ? 'riskLow' : 'center'); }
        return xv(v, c.center ? 'center' : 'cell');
      });
      rows.push({ cells, h: rowHeight(cells, widths) });
    }
    const lastR = rows.length - 1;
    return {
      name: model.type.short, cols: widths, rows, merges,
      freeze: { row: headR + 1, col: model.type.id === 'hazop' ? 0 : 1 },
      autoFilter: lastR > headR && model.type.id !== 'hazop' ? { r: headR, c: 0, r2: lastR, c2: nC - 1 } : null,
      printTitleRows: [headR, headR], landscape: model.type.orient === 'landscape', paper: model.meta.paper,
      header: `&L&8${xh(model.meta.company)}&C&8${xh(model.info.title)}&R&8${xh(model.meta.project)}`,
      footer: `&L&8${xh(model.info.docNo)} Rev ${xh(model.info.rev)}&C&8${xh(STATUS_TEXT[model.info.status] || model.info.status)}&R&8Page &P of &N`,
      gridLines: false,
    };
  }
  const xh = s => str(s).replace(/&/g, '&&');

  function formSheet(model) {
    const tables = [];
    model.items.forEach(it => (it.tables || []).forEach(t => tables.push(t)));
    const nC = Math.max(8, ...tables.map(t => t.columns.length));
    const widths = Array.from({ length: nC }, (_, i) => (i === 0 ? 24 : 14));
    const { rows, merges } = headerRows(model, nC);
    const half = Math.floor(nC / 2);
    const full = (cell, h) => { merges.push({ r: rows.length, c: 0, r2: rows.length, c2: nC - 1 }); rows.push({ cells: [cell].concat(Array.from({ length: nC - 1 }, () => ({ v: '', s: cell.s }))), h }); };
    for (const it of model.items) {
      if (it.hidden) continue;
      full({ v: `${it.tag ? it.tag + ' — ' : ''}${it.title || ''}${it.subtitle && it.subtitle !== it.title ? '  (' + it.subtitle + ')' : ''}`, s: 'section' }, 20);
      const kvs = (title, fields) => {
        full({ v: title.toUpperCase(), s: 'group' });
        for (let i = 0; i < fields.length; i += 2) {
          const r = rows.length;
          const cells = Array.from({ length: nC }, () => ({ v: '', s: 'cell' }));
          const put = (f, at) => {
            if (!f) return;
            cells[at] = { v: f.label, s: 'label' };
            cells[at + 1] = xv(f.v, 'cell');
            if (at + 1 < (at === 0 ? half : nC) - 1) merges.push({ r, c: at + 1, r2: r, c2: (at === 0 ? half : nC) - 1 });
          };
          put(fields[i], 0); put(fields[i + 1], half);
          rows.push({ cells, h: rowHeight([fields[i] ? fields[i].v : '', fields[i + 1] ? fields[i + 1].v : ''], [40, 40]) });
        }
      };
      if (model.type.layout === 'loops') kvs('Loop data', it.fields || []);
      for (const s of it.sections || []) kvs(s.title, s.fields);
      for (const t of it.tables || []) {
        full({ v: (t.title || (model.type.layout === 'loops' ? 'Loop components & wiring' : 'Table')).toUpperCase(), s: 'group' });
        rows.push({ cells: t.columns.map(c => ({ v: c.label, s: 'head' })), h: 24 });
        if (!t.rows.length) rows.push([{ v: 'None', s: 'muted' }]);
        for (const r of t.rows) { const cells = t.columns.map(c => xv(r.cells[c.key], c.center ? 'center' : 'cell')); rows.push({ cells, h: rowHeight(cells, widths) }); }
      }
      if (it.notes && str(it.notes.v)) {
        const r = rows.length;
        const cells = [{ v: it.notes.label || 'Notes', s: 'label' }].concat(Array.from({ length: nC - 1 }, () => ({ v: '', s: 'cell' })));
        cells[1] = { v: it.notes.v, s: 'cell' };
        merges.push({ r, c: 1, r2: r, c2: nC - 1 });
        rows.push({ cells, h: rowHeight([it.notes.v], [90]) });
      }
      rows.push([]); rows.push([]);
    }
    if (!model.items.some(it => !it.hidden)) rows.push([{ v: EMPTY_TEXT[model.type.id] || 'Nothing to show.', s: 'muted' }]);
    return {
      name: model.type.short, cols: widths, rows, merges, landscape: model.type.orient === 'landscape', paper: model.meta.paper, gridLines: false,
      header: `&L&8${xh(model.meta.company)}&C&8${xh(model.info.title)}&R&8${xh(model.meta.project)}`,
      footer: `&L&8${xh(model.info.docNo)} Rev ${xh(model.info.rev)}&R&8Page &P of &N`,
    };
  }

  function registerSheet(model) {
    const sh = tableSheet(model);
    // cover facts above the register table
    const cv = (model.cover && model.cover.fields) || [];
    const at = sh.rows.findIndex(r => r && r.cells && r.cells[0] && r.cells[0].s === 'head');
    const extra = [[{ v: 'ENGINEERING DOCUMENT PACKAGE', s: 'section' }]].concat(cv.map(f => [{ v: f.label, s: 'label' }, xv(f.v, 'cell')]), [[]]);
    sh.rows.splice(at, 0, ...extra);
    const shift = extra.length;
    sh.merges = sh.merges.map(m => (m.r >= at ? { r: m.r + shift, c: m.c, r2: m.r2 + shift, c2: m.c2 } : m));
    cv.forEach((f, i) => sh.merges.push({ r: at + 1 + i, c: 1, r2: at + 1 + i, c2: 4 }));
    sh.freeze = { row: at + shift + 1, col: 0 };
    sh.printTitleRows = [at + shift, at + shift];
    sh.autoFilter = null;
    sh.name = 'Register';
    return sh;
  }

  function sheetSpec(typeId, model) {
    model = model || buildModel(typeId);
    if (!model) return null;
    if (typeId === 'register') return registerSheet(model);
    if (model.type.layout === 'forms' || model.type.layout === 'loops') return formSheet(model);
    return tableSheet(model);
  }

  function exportXLSX(typeIds) {
    if (!doc() || !G() || !PID.XLSX) return false;
    typeIds = typeIds && typeIds.length ? typeIds : G().TYPES.map(t => t.id);
    const sheets = typeIds.map(id => safe(() => sheetSpec(id), null)).filter(Boolean);
    if (!sheets.length) { UI.toast('Nothing to export', { type: 'warn' }); return false; }
    const m = G().meta(doc());
    const blob = PID.XLSX.workbook({ title: typeIds.length === 1 ? G().typeById(typeIds[0]).title : 'Engineering document package', subject: m.project, author: m.preparedBy || m.company, sheets });
    UI.download(fileBase(typeIds) + '.xlsx', blob, PID.XLSX.MIME);
    UI.toast(`Excel workbook saved (${plural(sheets.length, ['sheet', 'sheets'])})`, { type: 'success' });
    return true;
  }

  function csvText(typeId) {
    const model = buildModel(typeId);
    if (!model) return '';
    const q = v => { const t = str(v); return /[",\n\r;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const out = [];
    if (model.rows) {
      out.push(model.columns.map(c => q(c.label)).join(','));
      for (const r of model.rows) {
        if (r.hidden) continue;
        if (r.kind === 'group') { out.push([q(`${r.cells.title} — ${r.cells.intent}`)].concat(model.columns.slice(1).map(() => '')).join(',')); continue; }
        out.push(model.columns.map(c => q(r.cells[c.key])).join(','));
      }
    } else {
      // wide format: one row per item, one column per field
      const labels = [];
      const seen = new Set();
      const add = l => { if (!seen.has(l)) { seen.add(l); labels.push(l); } };
      const flat = it => {
        const o = {};
        for (const f of (it.fields || []).concat(...(it.sections || []).map(s => s.fields))) { o[f.label] = f.v; add(f.label); }
        for (const t of it.tables || []) {
          const lab = t.title || 'Components';
          o[lab] = t.rows.map(r => t.columns.map(c => str(r.cells[c.key])).filter(Boolean).join(' ')).join('; ');
          add(lab);
        }
        if (it.notes) { o[it.notes.label || 'Notes'] = it.notes.v; add(it.notes.label || 'Notes'); }
        return o;
      };
      const items = model.items.filter(it => !it.hidden).map(it => ({ it, o: flat(it) }));
      out.push(['Item', 'Title'].concat(labels).map(q).join(','));
      for (const { it, o } of items) out.push([it.tag, it.title].concat(labels.map(l => o[l])).map(q).join(','));
    }
    return '﻿' + out.join('\r\n') + '\r\n';
  }
  function exportCSV(typeId) {
    if (!doc() || !G()) return false;
    UI.download(fileBase([typeId]) + '.csv', csvText(typeId), 'text/csv');
    UI.toast('CSV saved', { type: 'success' });
    return true;
  }

  /* ==============================================================================================================
   * Package settings
   * ============================================================================================================ */
  async function settingsDialog() {
    const d = doc();
    if (!d || !G()) return null;
    const st = G().store(d);
    const cur = G().meta(d, st);
    const def = G().meta(d, G().blankStore());
    const fields = [
      { key: 'company', label: 'Company', half: true }, { key: 'client', label: 'Client', half: true },
      { key: 'project', label: 'Project', half: true }, { key: 'projectNo', label: 'Project no.', half: true },
      { key: 'unit', label: 'Unit / area', half: true },
      { key: 'prefix', label: 'Document number prefix', half: true, hint: 'Numbers become PREFIX-CODE-001, e.g. 100-LL-001' },
      { key: 'rev', label: 'Revision', half: true }, { key: 'date', label: 'Issue date', half: true },
      { key: 'status', label: 'Status', type: 'select', half: true, options: STATUS_OPTS.map(s => ({ value: s, label: STATUS_TEXT[s] || s })) },
      { key: 'paper', label: 'Paper size', type: 'select', half: true, options: [{ value: 'A4', label: 'A4' }, { value: 'Letter', label: 'US Letter' }, { value: 'A3', label: 'A3' }] },
      { key: 'preparedBy', label: 'Prepared by', half: true }, { key: 'checkedBy', label: 'Checked by', half: true },
      { key: 'approvedBy', label: 'Approved by', half: true },
    ];
    const v = await UI.form({
      title: 'Document package settings', fields, values: cur, okLabel: 'Save',
      description: 'Shown in the title block of every document. Empty fields use the drawing\'s title block.',
    });
    if (!v) return null;
    mutate('Document package settings', s => {
      let changed = false;
      for (const f of fields) {
        const val = str(v[f.key]).trim();
        const prev = s.meta[f.key];
        if (!val || val === str(def[f.key])) { if (prev !== undefined) { delete s.meta[f.key]; changed = true; } } else if (prev !== val) { s.meta[f.key] = val; changed = true; }
      }
      return changed ? undefined : false;
    });
    return v;
  }

  async function docInfoDialog(typeId) {
    const d = doc();
    if (!d || !G()) return;
    const i = G().info(typeId, d);
    const v = await UI.form({
      title: `${G().typeById(typeId).title} — document data`, okLabel: 'Save',
      fields: [
        { key: 'docNo', label: 'Document no.' },
        { key: 'rev', label: 'Revision', half: true }, { key: 'date', label: 'Date', half: true },
        { key: 'status', label: 'Status', type: 'select', options: STATUS_OPTS.map(s => ({ value: s, label: STATUS_TEXT[s] || s })) },
        { key: 'remarks', label: 'Remarks', type: 'textarea', rows: 2 },
      ],
      values: { docNo: i.docNo, rev: i.rev, date: i.date, status: i.status, remarks: i.remarks },
    });
    if (!v) return;
    const def = G().info(typeId, d, Object.assign(G().blankStore(), { meta: G().store(d).meta }));
    mutate(`Document data of ${typeShort(typeId)}`, s => {
      const R = ((s.edits.register = s.edits.register || {})[typeId] = (s.edits.register || {})[typeId] || {});
      for (const k of ['docNo', 'rev', 'date', 'status', 'remarks']) {
        const val = str(v[k]).trim();
        if (!val || val === str(def[k])) delete R[k]; else R[k] = val;
      }
    });
  }

  /* ==============================================================================================================
   * Claude: HAZOP enrichment (needs the user's key; never required)
   * ============================================================================================================ */
  const HAZOP_TOOL = {
    name: 'enrich_hazop',
    description: 'Return additions to the HAZOP worksheet: extra causes, consequences, safeguards and recommendations for existing rows, risk ranking, and missing deviations.',
    input_schema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'One or two plain sentences about the most important findings.' },
        rows: {
          type: 'array',
          description: 'Additions for existing rows (use the row key exactly as given). Only add what is new and specific to this drawing.',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              causes: { type: 'array', items: { type: 'string' } },
              consequences: { type: 'array', items: { type: 'string' } },
              safeguards: { type: 'array', items: { type: 'string' }, description: 'Only safeguards that are on the drawing (name the tags).' },
              recommendations: { type: 'array', items: { type: 'string' } },
              severity: { type: 'integer', minimum: 1, maximum: 5 },
              likelihood: { type: 'integer', minimum: 1, maximum: 5 },
            },
            required: ['key'],
          },
        },
        newRows: {
          type: 'array',
          description: 'Missing credible deviations, each in an existing node (node key exactly as given).',
          items: {
            type: 'object',
            properties: {
              node: { type: 'string' }, guide: { type: 'string', enum: ['NO', 'MORE', 'LESS', 'REVERSE', 'OTHER THAN', 'AS WELL AS', 'PART OF'] },
              parameter: { type: 'string' }, causes: { type: 'array', items: { type: 'string' } }, consequences: { type: 'array', items: { type: 'string' } },
              safeguards: { type: 'array', items: { type: 'string' } }, recommendations: { type: 'array', items: { type: 'string' } },
              severity: { type: 'integer', minimum: 1, maximum: 5 }, likelihood: { type: 'integer', minimum: 1, maximum: 5 },
            },
            required: ['node', 'guide', 'parameter'],
          },
        },
      },
      required: ['rows'],
    },
  };
  const HAZOP_SYSTEM = [
    'You are an experienced process safety engineer facilitating a HAZOP study of a P&ID.',
    'You receive a description of the drawing and the current HAZOP worksheet (nodes, deviations, causes, consequences, safeguards, recommendations).',
    'Improve it: add credible causes and consequences specific to this process and fluid, list only safeguards that are actually on the drawing (by tag),',
    'rank severity and likelihood on 1-5 scales (risk rank = S x L), and write actionable recommendations. Add missing credible deviations sparingly.',
    'Keep every entry short (under 15 words), concrete and in plain engineering English. Never invent equipment that is not on the drawing. Call enrich_hazop.',
  ].join('\n');

  const bullets = s => str(s).split('\n').map(x => x.replace(/^\s*[•\-*]\s*/, '').trim()).filter(Boolean);
  const toBullets = xs => xs.filter(Boolean).map(x => `• ${x}`).join('\n');
  function mergeList(cur, add) {
    const have = bullets(cur);
    const low = new Set(have.map(x => x.toLowerCase()));
    const extra = (Array.isArray(add) ? add : []).map(x => str(x).trim()).filter(x => x && !low.has(x.toLowerCase()) && !have.some(h => h.toLowerCase().indexOf(x.toLowerCase()) >= 0));
    if (!extra.length) return null;
    const keep = have.filter(x => !/^none shown on the p&id$/i.test(x));
    return toBullets(keep.concat(extra));
  }

  function hazopPrompt(model) {
    const d = doc();
    const ctxText = safe(() => (PID.AIClaude && PID.AIClaude.docContext ? PID.AIClaude.docContext(d) : ''), '') || '';
    const lines = [];
    let node = null;
    for (const r of model.rows) {
      if (r.hidden) continue;
      if (r.kind === 'group') { node = r; lines.push(`\nNODE key="${r.key}": ${r.cells.title} | ${r.cells.intent}`); continue; }
      lines.push(`  ROW key="${r.key}" ${r.cells.ref} ${r.cells.deviation}; causes: ${bullets(r.cells.causes).join(' / ') || '-'}; consequences: ${bullets(r.cells.cons).join(' / ') || '-'}; ` +
        `safeguards: ${bullets(r.cells.safeg).join(' / ') || '-'}; S=${r.cells.s} L=${r.cells.l}; rec: ${bullets(r.cells.rec).join(' / ') || '-'}`);
    }
    return [ctxText ? 'Drawing:\n' + ctxText : '', '', 'Current HAZOP worksheet:', lines.join('\n'), '', 'Return your additions with enrich_hazop.'].join('\n');
  }

  /** Apply a Claude result -> {rows, added} counts (one commit). */
  function applyHazop(input, model, meta) {
    const rowsByKey = new Map(model.rows.filter(r => r.kind !== 'group').map(r => [r.key, r]));
    const nodes = new Set(model.rows.filter(r => r.kind === 'group').map(r => r.key));
    let nRows = 0, nAdded = 0;
    const touched = [];
    const ok = mutate('Enrich HAZOP with Claude', st => {
      for (const x of Array.isArray(input.rows) ? input.rows : []) {
        const r = x && rowsByKey.get(str(x.key));
        if (!r) continue;
        let any = false;
        const put = (col, val) => { if (val === null || val === undefined) return; setEdit(st, 'hazop', r.key, col, val, r.user ? undefined : r.auto[col]); any = true; };
        put('causes', mergeList(r.cells.causes, x.causes));
        put('cons', mergeList(r.cells.cons, x.consequences));
        put('safeg', mergeList(r.cells.safeg, x.safeguards));
        put('rec', mergeList(r.cells.rec, x.recommendations));
        const S = parseInt(x.severity, 10), L = parseInt(x.likelihood, 10);
        if (S >= 1 && S <= 5 && String(S) !== str(r.cells.s)) put('s', String(S));
        if (L >= 1 && L <= 5 && String(L) !== str(r.cells.l)) put('l', String(L));
        if (any) { nRows++; touched.push(r.key); }
      }
      for (const x of Array.isArray(input.newRows) ? input.newRows : []) {
        if (!x || !nodes.has(str(x.node))) continue;
        const guide = str(x.guide).toUpperCase() || 'OTHER THAN';
        const param = str(x.parameter).trim() || 'Condition';
        const key = `ai:${PID.uid('h')}`;
        const S = parseInt(x.severity, 10), L = parseInt(x.likelihood, 10);
        (st.extra.hazop = st.extra.hazop || []).push({
          key, after: '', group: str(x.node), src: 'claude',
          cells: {
            ref: '', guide, deviation: `${guide === 'OTHER THAN' ? 'Other than' : guide.charAt(0) + guide.slice(1).toLowerCase()} ${param.toLowerCase()}`,
            causes: toBullets(x.causes || []), cons: toBullets(x.consequences || []), safeg: toBullets(x.safeguards || []) || '• None shown on the P&ID',
            s: S >= 1 && S <= 5 ? String(S) : '', l: L >= 1 && L <= 5 ? String(L) : '', r: '', rec: toBullets(x.recommendations || []), by: '', status: 'Open',
          },
        });
        nAdded++;
        touched.push(key);
      }
      if (!nRows && !nAdded) return false;
      st.ai.hazop = { at: Date.now(), model: str(meta && meta.model), summary: str(input.summary).slice(0, 600), keys: touched.slice(0, 400) };
    });
    return { ok, rows: nRows, added: nAdded };
  }

  async function enrichHazop() {
    const AI = PID.AIClaude;
    if (!doc() || !G()) return null;
    if (!AI || !AI.hasKey || !AI.hasKey() || !AI.toolCall) {
      UI.modal({
        title: 'Enrich the HAZOP with Claude', width: 460,
        body: el('div', { class: 'dialog-message' }, 'The worksheet is already pre-filled from the drawing (offline). With your own Anthropic API key, Claude can add process-specific causes, consequences, safeguards, risk ranking and missing deviations.\n\nAdd a key in Tools ▸ Assistant settings, then run this again.'),
        buttons: [
          PID.Commands && PID.Commands.has('tools.assistantSettings') ? { label: 'Assistant settings…', icon: 'settings', left: true, onClick: () => { setTimeout(() => PID.Commands.run('tools.assistantSettings'), 0); } } : null,
          { label: 'OK', primary: true },
        ].filter(Boolean),
      });
      return null;
    }
    const model = buildModel('hazop');
    if (!model || !model.rows.some(r => r.kind !== 'group')) { UI.toast('The HAZOP worksheet has no deviations yet — draw the main process lines first', { type: 'info' }); return null; }
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const status = el('div', { class: 'dx-ai-status' }, el('span', { class: 'dx-spin' }), el('span', { class: 'dx-ai-msg' }, 'Sending the worksheet to Claude…'));
    const dlg = UI.modal({
      title: 'Enriching the HAZOP with Claude', width: 440, closeOnBackdrop: false,
      body: el('div', null, status, el('div', { class: 'dialog-message dim' }, 'Additions are applied as one step — Undo reverts them. Rows changed by Claude are marked "AI".')),
      buttons: [{ label: 'Cancel', onClick: () => { if (ctl) ctl.abort(); } }],
      onClose: () => { if (ctl && !done) ctl.abort(); },
    });
    let done = false;
    try {
      const res = await AI.toolCall({
        system: HAZOP_SYSTEM, text: hazopPrompt(model), tool: HAZOP_TOOL, signal: ctl ? ctl.signal : undefined,
        onProgress: p => { const m = status.querySelector('.dx-ai-msg'); if (m && p) m.textContent = p.phase === 'connecting' ? 'Waiting for Claude…' : `Receiving… ${p.chars ? p.chars + ' characters' : ''}`; },
      });
      done = true;
      dlg.close();
      const r = applyHazop(res.input || {}, model, res);
      if (!r.ok) { UI.toast('Claude had nothing to add to this worksheet', { type: 'info' }); return r; }
      UI.toast(`Claude enriched ${plural(r.rows, ['row', 'rows'])}${r.added ? ` and added ${plural(r.added, ['deviation', 'deviations'])}` : ''}`, {
        type: 'success', timeout: 6000, action: { label: 'Undo', onClick: () => PID.Commands.run('edit.undo') },
      });
      if (ui.modal) { ui.active = 'hazop'; render(); }
      return r;
    } catch (e) {
      done = true;
      dlg.close();
      if (e && e.code === 'aborted') return null;
      const hint = e && AI.hints && AI.hints[e.code];
      UI.toast(hint || (e && e.message) || 'Claude could not enrich the worksheet', { type: 'error', timeout: 7000 });
      return null;
    }
  }

  /* ==============================================================================================================
   * Documents workspace (modal)
   * ============================================================================================================ */
  const LS_KEY = 'pid.docs.ui';
  const ui = { modal: null, active: 'register', filter: '', showHidden: false, zoom: 'fit', model: null, timer: 0, pendingFocus: null, editing: null, lastPrint: '' };
  try { const o = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); if (o.zoom) ui.zoom = o.zoom; if (o.active) ui.active = o.active; } catch (e) { /* ignore */ }
  const saveUI = () => { try { localStorage.setItem(LS_KEY, JSON.stringify({ zoom: ui.zoom, active: ui.active })); } catch (e) { /* ignore */ } };

  const GROUPS = [
    ['Package', ['register']],
    ['Equipment', ['equipment']],
    ['Instrumentation', ['instruments', 'instDatasheets', 'loops']],
    ['Piping', ['valves', 'lines', 'tieins']],
    ['Safety', ['hazop']],
  ];

  function open(typeId) {
    if (!doc() || !G()) { UI.toast('Open a drawing first', { type: 'info' }); return false; }
    if (typeId && G().typeById(typeId)) ui.active = typeId;
    if (!G().typeById(ui.active)) ui.active = 'register';
    if (ui.modal) { render(); return true; }
    injectCSS();
    const root = el('div', { class: 'dx-root' });
    ui.modal = UI.modal({
      title: 'Engineering documents', live: true, body: root, width: 'calc(100vw - 32px)', className: 'modal-full dx-modal',
      onClose: () => { if (ui.editing) finishEdit(true); ui.modal = null; ui.root = null; saveUI(); },
    });
    ui.root = root;
    root.addEventListener('keydown', onKey);
    buildShell();
    render();
    return true;
  }
  function close() { if (ui.modal) ui.modal.close('close'); }

  function buildShell() {
    const root = ui.root;
    root.textContent = '';
    ui.side = el('nav', { class: 'dx-side', 'aria-label': 'Documents' });
    ui.bar = el('div', { class: 'dx-bar' });
    ui.stage = el('div', { class: 'dx-stage', tabindex: '-1', autofocus: '' });
    ui.pages = el('div', { class: 'dx-pages dx-doc' });
    ui.stage.appendChild(ui.pages);
    root.append(ui.side, el('div', { class: 'dx-main' }, ui.bar, ui.stage));
    ui.pages.addEventListener('mousedown', onPaperDown);
    ui.pages.addEventListener('click', onPaperClick);
    ui.pages.addEventListener('contextmenu', onPaperMenu);
    ui.pages.addEventListener('focusout', e => { if (!ui.rendering && ui.editing && e.target === ui.editing.el) finishEdit(false); });
    if (typeof ResizeObserver === 'function') { ui.ro = new ResizeObserver(() => applyZoom()); ui.ro.observe(ui.stage); }
  }

  function schedule() {
    if (!ui.modal) return;
    clearTimeout(ui.timer);
    ui.timer = setTimeout(render, 30);
  }

  function render() {
    if (!ui.modal || !ui.root || !G()) return;
    const d = doc();
    if (!d) return;
    ui.stale = false;
    const st = G().store(d);
    ui.store = st;
    ui.model = safe(() => buildModel(ui.active, d), null);
    renderSide(st);
    renderBar(st);
    const scroll = ui.stage.scrollTop;
    const aiKeys = ui.active === 'hazop' && st.ai && st.ai.hazop && Array.isArray(st.ai.hazop.keys) ? new Set(st.ai.hazop.keys) : null;
    // a cell being edited survives the re-render (text and caret kept)
    const keep = ui.editing ? { addr: ui.editing.addr, orig: ui.editing.orig, text: ui.editing.el.innerText, caret: caretOf(ui.editing.el) } : null;
    if (ui.editing) { ui.editing.el.removeEventListener('keydown', onCellKey); ui.editing = null; }
    ui.rendering = true;
    ui.pages.innerHTML = ui.model ? modelHTML(ui.model, { ed: true, filter: ui.filter, showHidden: ui.showHidden, aiKeys }) : '<div class="dx-error">This document could not be generated.</div>';
    ui.rendering = false;
    decoratePageBars();
    applyZoom();
    ui.stage.scrollTop = scroll;
    if (keep) {
      const c = findCell(keep.addr);
      if (c) { c.textContent = keep.text; beginEdit(c, { caret: keep.caret }); ui.editing.orig = keep.orig; }
    }
    if (ui.pendingFocus) { const a = ui.pendingFocus; ui.pendingFocus = null; focusAddr(a); }
  }

  function renderSide(st) {
    const side = ui.side;
    side.textContent = '';
    const d = doc();
    const ctx = G().context(d);
    for (const [label, ids] of GROUPS) {
      side.appendChild(el('div', { class: 'dx-side-h' }, label));
      for (const id of ids) {
        const t = G().typeById(id);
        if (!t) continue;
        const inf = G().info(id, d, st);
        const n = id === 'register' ? null : safe(() => G().build(id, d, { ctx, store: st }).stats.count, 0);
        const edits = editCount(st, id);
        const b = el('button', { type: 'button', class: ['dx-doc-btn', id === ui.active ? 'active' : ''], 'aria-current': id === ui.active ? 'page' : null, dataset: { doc: id } },
          ic(t.icon, 16),
          el('span', { class: 'dx-doc-txt' },
            el('span', { class: 'dx-doc-name' }, t.title),
            el('span', { class: 'dx-doc-sub' }, inf.docNo, n !== null ? el('span', { class: 'dx-doc-n' }, ` · ${plural(n, t.noun || ['item', 'items'])}`) : null)),
          edits ? el('span', { class: 'dx-badge', title: `${plural(edits, ['manual change', 'manual changes'])}` }, ic('edit', 11), String(edits)) : null);
        b.addEventListener('click', () => { if (ui.editing) finishEdit(false); ui.active = id; ui.filter = ''; saveUI(); render(); ui.stage.scrollTop = 0; });
        side.appendChild(b);
      }
    }
    const foot = el('div', { class: 'dx-side-foot' },
      sideBtn('Package settings…', 'settings', () => settingsDialog()),
      sideBtn('Print package / PDF', 'printer', () => print()),
      sideBtn('Export package (.xlsx)', 'sheet-xlsx', () => exportXLSX()));
    side.appendChild(foot);
  }
  const sideBtn = (label, icon, fn) => el('button', { type: 'button', class: 'btn btn-ghost btn-sm dx-side-act', onClick: fn }, el('span', { class: 'btn-icon', html: UI.icon(icon, 14) }), label);

  function tbtn(label, icon, fn, opts) {
    opts = opts || {};
    const b = el('button', { type: 'button', class: ['btn', 'btn-sm', opts.primary ? 'btn-primary' : '', opts.ghost !== false && !opts.primary ? 'btn-ghost' : '', opts.cls || ''], title: opts.title || label, 'aria-label': opts.text === false ? label : null, disabled: !!opts.disabled, dataset: opts.key ? { act: opts.key } : {} },
      icon ? el('span', { class: 'btn-icon', html: UI.icon(icon, 14) }) : null, opts.text === false ? null : label);
    b.addEventListener('click', e => { e.preventDefault(); fn(b); });
    return b;
  }

  function renderBar(st) {
    const bar = ui.bar;
    bar.textContent = '';
    const t = G().typeById(ui.active);
    const inf = G().info(ui.active, doc(), st);
    const m = ui.model;
    const isTable = m && !!m.rows && ui.active !== 'register';
    const hiddenN = (st.hidden[ui.active] || []).length;
    const edits = editCount(st, ui.active);
    const C = PID.Commands;
    const title = el('div', { class: 'dx-bar-title' },
      el('div', { class: 'dx-bar-name' }, t.title),
      el('button', { type: 'button', class: 'dx-chip', title: 'Edit document number, revision, date and status', onClick: () => docInfoDialog(ui.active) },
        el('span', { class: 'dx-mono-ui' }, inf.docNo), el('span', { class: 'dx-chip-sep' }, '·'), `Rev ${inf.rev}`, el('span', { class: 'dx-chip-sep' }, '·'), inf.status, ic('edit', 11)));
    const search = el('input', { class: 'input dx-search', type: 'search', placeholder: isTable ? 'Filter rows…' : 'Filter…', value: ui.filter, 'aria-label': 'Filter the document' });
    search.addEventListener('input', () => { ui.filter = search.value; renderPagesOnly(); });
    const left = el('div', { class: 'dx-bar-group' },
      tbtn('Undo', 'undo', () => C && C.run('edit.undo'), { text: false, title: 'Undo (Ctrl+Z)', disabled: !(C && C.get('edit.undo') && (!C.get('edit.undo').enabled || C.get('edit.undo').enabled())) }),
      tbtn('Redo', 'redo', () => C && C.run('edit.redo'), { text: false, title: 'Redo (Ctrl+Y)', disabled: !(C && C.get('edit.redo') && (!C.get('edit.redo').enabled || C.get('edit.redo').enabled())) }));
    const tools = el('div', { class: 'dx-bar-group' });
    if (isTable) tools.appendChild(tbtn(ui.active === 'hazop' ? 'Add deviation' : 'Add row', 'plus', () => addRowAtEnd(), { key: 'add' }));
    if (hiddenN) tools.appendChild(tbtn(ui.showHidden ? `Hide excluded (${hiddenN})` : `Show excluded (${hiddenN})`, ui.showHidden ? 'eye-off' : 'eye', () => { ui.showHidden = !ui.showHidden; render(); }, { key: 'hidden' }));
    if (edits) tools.appendChild(tbtn('Revert…', 'restore', () => revertDoc(ui.active), { title: 'Discard all manual changes of this document', key: 'revert' }));
    if (ui.active === 'hazop') {
      const AI = PID.AIClaude;
      tools.appendChild(tbtn('Enrich with Claude', 'sparkles', () => enrichHazop(), { key: 'ai', cls: 'dx-ai-btn', title: AI && AI.hasKey && AI.hasKey() ? 'Let Claude add causes, consequences, safeguards and risk ranking' : 'Needs your Anthropic API key (Tools ▸ Assistant settings)' }));
    }
    const zoomSel = el('select', { class: 'select dx-zoom', 'aria-label': 'Zoom', title: 'Zoom' },
      ...[['fit', 'Fit width'], ['0.75', '75 %'], ['1', '100 %'], ['1.25', '125 %'], ['1.5', '150 %']].map(([v, l]) => el('option', { value: v, selected: String(ui.zoom) === v }, l)));
    zoomSel.addEventListener('change', () => { ui.zoom = zoomSel.value; saveUI(); applyZoom(); });
    const out = el('div', { class: 'dx-bar-group' },
      tbtn('Print / PDF', 'printer', () => print([ui.active]), { title: 'Print this document or save it as PDF (Ctrl+P)', key: 'print' }),
      tbtn('Excel', 'sheet-xlsx', () => exportXLSX([ui.active]), { title: 'Export this document as an Excel workbook (.xlsx)', key: 'xlsx' }),
      tbtn('CSV', 'download', () => exportCSV(ui.active), { title: 'Export as CSV', key: 'csv' }));
    bar.append(title, left, el('div', { class: 'dx-bar-spacer' }), tools, search, zoomSel, out);
    const hint = ui.active === 'register' ? 'Click any value to edit it. Document numbers, revisions and status set here appear in every title block.'
      : 'Click any cell to edit it · Enter: next row · Tab: next cell · Shift+Enter: new line · Esc: cancel · right-click for row actions';
    const aiInfo = ui.active === 'hazop' && st.ai && st.ai.hazop ? ` · Enriched by Claude ${safe(() => PID.fmtDate(st.ai.hazop.at), '')}` : '';
    bar.appendChild(el('div', { class: 'dx-bar-hint' }, hint + aiInfo, edits ? el('span', { class: 'dx-legend-ed' }, el('i'), 'edited') : null));
  }

  function renderPagesOnly() {
    if (!ui.model) return;
    const st = ui.store || G().store(doc());
    const aiKeys = ui.active === 'hazop' && st.ai && st.ai.hazop && Array.isArray(st.ai.hazop.keys) ? new Set(st.ai.hazop.keys) : null;
    ui.pages.innerHTML = modelHTML(ui.model, { ed: true, filter: ui.filter, showHidden: ui.showHidden, aiKeys });
    decoratePageBars();
    applyZoom();
  }

  /** Action bars above datasheet / loop pages (screen only). */
  function decoratePageBars() {
    if (!ui.model || !ui.model.items) return;
    for (const bar of ui.pages.querySelectorAll('.dx-pagebar')) {
      const key = bar.dataset.item;
      const it = ui.model.items.find(x => x.key === key);
      if (!it) continue;
      const hidden = bar.dataset.hidden === '1';
      const nEd = Object.keys(((ui.store || {}).edits || {})[ui.active] ? ui.store.edits[ui.active][key] || {} : {}).length;
      bar.append(...[
        el('span', { class: 'dx-pagebar-t' }, it.tag || it.title || ''),
        hidden ? el('span', { class: 'badge warn' }, 'Excluded') : null,
        nEd ? el('span', { class: 'badge accent' }, plural(nEd, ['edit', 'edits'])) : null,
        el('span', { class: 'dx-bar-spacer' }),
        (it.ids || []).length ? tbtn('Show on drawing', 'search', () => showOnDrawing(it.ids)) : null,
        nEd ? tbtn('Revert', 'restore', () => mutate(`Revert ${it.tag || 'item'} in ${typeShort(ui.active)}`, s => { if (!s.edits[ui.active] || !s.edits[ui.active][key]) return false; delete s.edits[ui.active][key]; })) : null,
        hidden ? tbtn('Include', 'eye', () => setHidden(ui.active, key, false)) : tbtn('Exclude', 'eye-off', () => setHidden(ui.active, key, true), { title: 'Leave this item out of the document' })].filter(Boolean));
    }
  }

  function applyZoom() {
    if (!ui.pages || !ui.stage) return;
    let z = parseFloat(ui.zoom);
    if (!(z > 0)) {
      const first = ui.pages.querySelector('.dx-page');
      const w = first ? first.offsetWidth : 1123;
      const avail = ui.stage.clientWidth - 64;
      z = Math.max(0.4, Math.min(1.1, avail / (w || 1123)));
    }
    ui.pages.style.zoom = String(Math.round(z * 1000) / 1000);
  }

  /* ---------------- inline editing ---------------- */

  const cellOf = t => (t && t.closest ? t.closest('[data-s]') : null);
  function addrOf(c) { return c ? { s: c.dataset.s, r: c.dataset.r, c: c.dataset.c } : null; }
  function findCell(a) {
    if (!a || !ui.pages) return null;
    return Array.from(ui.pages.querySelectorAll('[data-s]')).find(x => x.dataset.s === a.s && x.dataset.r === a.r && x.dataset.c === a.c) || null;
  }
  function focusAddr(a, opts) {
    const c = findCell(a);
    if (c) beginEdit(c, opts);
  }

  function beginEdit(c, opts) {
    if (!c) return;
    if (ui.editing && ui.editing.el === c) return;
    if (ui.editing) finishEdit(false);
    c.contentEditable = 'plaintext-only';
    if (c.contentEditable !== 'plaintext-only') c.contentEditable = 'true';
    c.spellcheck = false;
    c.classList.add('dx-editing');
    ui.editing = { el: c, addr: addrOf(c), orig: c.textContent };
    if (!opts || !opts.fromMouse) {
      c.focus({ preventScroll: !!(opts && opts.caret !== undefined) });
      if (opts && opts.caret !== undefined) setCaret(c, opts.caret);
      else {
        const sel = window.getSelection();
        const r = document.createRange();
        r.selectNodeContents(c);
        if (!(opts && opts.selectAll)) r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
    c.addEventListener('keydown', onCellKey);
  }

  /** Caret position (characters from the start) inside a cell, or -1. */
  function caretOf(c) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !c.contains(sel.anchorNode)) return -1;
    const r = document.createRange();
    r.selectNodeContents(c);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    return r.toString().length;
  }
  function setCaret(c, pos) {
    const sel = window.getSelection();
    const r = document.createRange();
    const t = c.firstChild;
    if (t && t.nodeType === 3 && pos >= 0) { r.setStart(t, Math.min(pos, t.length)); r.collapse(true); } else { r.selectNodeContents(c); r.collapse(false); }
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function finishEdit(cancel) {
    const e = ui.editing;
    if (!e) return;
    ui.editing = null;
    const c = e.el;
    c.removeEventListener('keydown', onCellKey);
    c.classList.remove('dx-editing');
    let val = c.innerText !== undefined ? c.innerText : c.textContent;
    val = str(val).replace(/\r\n?/g, '\n').replace(/ /g, ' ').replace(/\n+$/, '').replace(/[ \t]+$/gm, '');
    c.removeAttribute('contenteditable');
    if (cancel) { c.textContent = e.orig; if (ui.stale) schedule(); return; }
    if (val === str(e.orig).replace(/\n+$/, '')) { if (ui.stale) schedule(); return; }
    commitCell(e.addr, val);
  }

  function commitCell(a, val) {
    const tid = ui.active;
    const m = ui.model;
    if (!m) return;
    if (a.s === 'cv') {
      const f = (m.cover && m.cover.fields || []).find(x => x.k === a.c);
      mutate('Edit cover sheet', st => { setEdit(st, 'cover', 'cover', a.c, val, f ? f.auto : undefined); });
      return;
    }
    if (a.s === 't') {
      const r = m.rows.find(x => x.key === a.r);
      const auto = r && !r.user ? (r.kind === 'group' ? r.auto[a.c] : r.auto[a.c]) : undefined;
      const col = (m.columns || []).find(c => c.key === a.c);
      mutate(`Edit ${typeShort(tid)}${col ? ' — ' + col.label.toLowerCase() : ''}`, st => {
        if (tid === 'register' && r) {
          // the register shows numbers from info(); clearing returns to the default
          const R = ((st.edits.register = st.edits.register || {})[r.key] = (st.edits.register || {})[r.key] || {});
          if (!val) delete R[a.c]; else R[a.c] = val;
          return;
        }
        setEdit(st, tid, a.r, a.c, val, auto);
      });
      return;
    }
    if (a.s === 'f') {
      const it = (m.items || []).find(x => x.key === a.r);
      let auto;
      if (it) {
        const f = (it.fields || []).concat(...(it.sections || []).map(s => s.fields)).find(x => x.k === a.c);
        if (f) auto = f.auto;
        else if (it.notes && it.notes.k === a.c) auto = it.notes.auto;
        else {
          const [tk, rk, ck] = a.c.split(':');
          const tb = (it.tables || []).find(x => x.k === tk);
          const row = tb && tb.rows.find(x => x.key === rk);
          if (row) auto = (row.auto || {})[ck];
        }
      }
      mutate(`Edit ${typeShort(tid)}${it && it.tag ? ' — ' + it.tag : ''}`, st => { setEdit(st, tid, a.r, a.c, val, auto); });
    }
  }

  /** Next / previous editable cell: same column next row (dir 'down'/'up') or document order (dir 'next'/'prev'). */
  function neighbour(c, dir) {
    const all = Array.from(ui.pages.querySelectorAll('[data-s]'));
    const i = all.indexOf(c);
    if (i < 0) return null;
    if (dir === 'next') return all[i + 1] || null;
    if (dir === 'prev') return all[i - 1] || null;
    const step = dir === 'up' ? -1 : 1;
    for (let j = i + step; j >= 0 && j < all.length; j += step) if (all[j].dataset.c === c.dataset.c && all[j].dataset.s === c.dataset.s) return all[j];
    return null;
  }

  function onCellKey(e) {
    const c = e.currentTarget;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishEdit(true); c.focus(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation();
      moveFrom(c, e.ctrlKey || e.metaKey ? null : 'down');
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault(); e.stopPropagation();
      moveFrom(c, e.shiftKey ? 'prev' : 'next');
      return;
    }
    e.stopPropagation(); // Ctrl+Z etc. stay native text editing inside the cell
  }
  function moveFrom(c, dir) {
    const nb = dir ? neighbour(c, dir) : null;
    finishEdit(false);   // commits; the re-render that follows keeps the next cell's edit
    if (nb && nb.isConnected) beginEdit(nb, { selectAll: true });
  }

  function onPaperDown(e) {
    if (e.button !== 0) return;
    const c = cellOf(e.target);
    if (!c || (ui.editing && ui.editing.el === c)) return;
    beginEdit(c, { fromMouse: true });
  }
  function onPaperClick(e) {
    const c = cellOf(e.target);
    if (c && ui.editing && ui.editing.el === c && document.activeElement !== c) c.focus();
  }

  function onKey(e) {
    if (ui.editing) return;
    const k = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (k === 'z' || k === 'Z') && !e.shiftKey && !UI.isTyping(e)) { e.preventDefault(); PID.Commands.run('edit.undo'); return; }
    if (mod && !e.altKey && ((k === 'y' || k === 'Y') || ((k === 'z' || k === 'Z') && e.shiftKey)) && !UI.isTyping(e)) { e.preventDefault(); PID.Commands.run('edit.redo'); return; }
    if (mod && !e.altKey && (k === 'p' || k === 'P')) { e.preventDefault(); print([ui.active]); return; }
    if (mod && !e.altKey && (k === 'f' || k === 'F')) { e.preventDefault(); const s = ui.bar && ui.bar.querySelector('.dx-search'); if (s) { s.focus(); s.select(); } return; }
    if (!mod && !UI.isTyping(e) && (k === 'ArrowDown' || k === 'ArrowUp') && e.altKey) {
      e.preventDefault();
      const ids = G().TYPES.map(t => t.id);
      const i = ids.indexOf(ui.active);
      ui.active = ids[(i + (k === 'ArrowDown' ? 1 : -1) + ids.length) % ids.length];
      ui.filter = '';
      saveUI(); render();
    }
  }

  /* ---------------- row / item actions ---------------- */

  function rowOf(key) { return ui.model && ui.model.rows ? ui.model.rows.find(r => r.key === key) : null; }

  function onPaperMenu(e) {
    const tr = e.target.closest && e.target.closest('tr[data-row]');
    const page = e.target.closest && e.target.closest('.dx-page[data-item]');
    const cell = cellOf(e.target);
    const items = [];
    if (cell && cell.dataset.edited === '1') {
      const a = addrOf(cell);
      items.push({ label: 'Revert to generated value', icon: 'restore', onClick: () => revertCell(a) });
    }
    if (tr && ui.model && ui.model.rows && ui.active !== 'register') {
      const r = rowOf(tr.dataset.row);
      if (r) {
        if (items.length) items.push('-');
        items.push(...rowMenu(r));
      }
    } else if (page && ui.model && ui.model.items) {
      const it = ui.model.items.find(x => x.key === page.dataset.item);
      if (it) {
        if (items.length) items.push('-');
        if ((it.ids || []).length) items.push({ label: 'Show on drawing', icon: 'search', onClick: () => showOnDrawing(it.ids) });
        items.push(it.hidden ? { label: 'Include in document', icon: 'eye', onClick: () => setHidden(ui.active, it.key, false) }
          : { label: 'Exclude from document', icon: 'eye-off', onClick: () => setHidden(ui.active, it.key, true) });
      }
    }
    if (!items.length) return;
    e.preventDefault();
    if (ui.editing) finishEdit(false);
    UI.contextMenu(e.clientX, e.clientY, items);
  }

  function rowMenu(r) {
    const tid = ui.active;
    const out = [];
    const nEd = Object.keys(r.edited || {}).length;
    if (r.kind === 'group') {
      out.push({ label: 'Add deviation to this node', icon: 'plus', onClick: () => addRow(tid, { group: r.key, after: lastInGroup(r.key) }) });
    } else {
      out.push({ label: tid === 'hazop' ? 'Insert deviation below' : 'Insert row below', icon: 'plus', onClick: () => addRow(tid, { after: r.key, group: r.group }) });
      out.push({ label: 'Duplicate row', icon: 'duplicate', onClick: () => addRow(tid, { after: r.key, group: r.group, cells: Object.assign({}, r.cells) }) });
    }
    if (nEd && !r.user) out.push({ label: 'Revert row edits', icon: 'restore', onClick: () => mutate(`Revert row in ${typeShort(tid)}`, st => { if (!st.edits[tid] || !st.edits[tid][r.key]) return false; delete st.edits[tid][r.key]; }) });
    out.push('-');
    if (r.user) out.push({ label: 'Delete row', icon: 'trash', danger: true, onClick: () => deleteUserRow(tid, r.key) });
    else if (r.hidden) out.push({ label: 'Restore row', icon: 'eye', onClick: () => setHidden(tid, r.key, false) });
    else out.push({ label: r.kind === 'group' ? 'Exclude node' : 'Exclude row', icon: 'eye-off', onClick: () => setHidden(tid, r.key, true) });
    if ((r.ids || []).length) { out.push('-'); out.push({ label: 'Show on drawing', icon: 'search', onClick: () => showOnDrawing(r.ids) }); }
    return out;
  }
  function lastInGroup(groupKey) {
    const rows = ui.model.rows.filter(r => r.group === groupKey);
    return rows.length ? rows[rows.length - 1].key : groupKey;
  }

  function addRow(tid, o) {
    const key = `u:${PID.uid('r')}`;
    const cols = (ui.model && ui.model.columns) || [];
    const cells = o.cells ? Object.assign({}, o.cells) : {};
    if (!o.cells && tid === 'hazop') Object.assign(cells, { guide: 'OTHER THAN', deviation: '', s: '', l: '', status: 'Open' });
    if (o.cells && tid === 'hazop') cells.ref = '';
    cols.forEach(c => { if (cells[c.key] === undefined) cells[c.key] = ''; });
    const ok = mutate(tid === 'hazop' ? 'Add HAZOP deviation' : `Add row to ${typeShort(tid)}`, st => {
      (st.extra[tid] = st.extra[tid] || []).push({ key, after: o.after || '', group: o.group || '', src: 'user', cells });
    });
    if (ok) {
      const first = cols.find(c => !c.noEdit && !c.risk && (tid !== 'hazop' || c.key === 'deviation')) || cols[0];
      ui.pendingFocus = first ? { s: 't', r: key, c: first.key } : null;
    }
    return ok ? key : null;
  }
  function addRowAtEnd() {
    const tid = ui.active;
    if (tid === 'hazop') {
      const groups = ui.model.rows.filter(r => r.kind === 'group');
      const g = groups[groups.length - 1];
      return addRow(tid, g ? { group: g.key, after: lastInGroup(g.key) } : {});
    }
    const rows = ui.model.rows;
    return addRow(tid, { after: rows.length ? rows[rows.length - 1].key : '' });
  }
  function deleteUserRow(tid, key) {
    mutate(`Delete row from ${typeShort(tid)}`, st => {
      const L = st.extra[tid] || [];
      const i = L.findIndex(x => x.key === key);
      if (i < 0) return false;
      L.splice(i, 1);
      // rows anchored to the deleted one move to its anchor
      const gone = L.filter(x => x.after === key);
      gone.forEach(x => { x.after = ''; });
    });
  }
  function setHidden(tid, key, on) {
    mutate(on ? `Exclude from ${typeShort(tid)}` : `Include in ${typeShort(tid)}`, st => {
      const L = (st.hidden[tid] = st.hidden[tid] || []);
      const i = L.indexOf(key);
      if (on && i < 0) L.push(key); else if (!on && i >= 0) L.splice(i, 1); else return false;
    });
  }
  function revertCell(a) {
    const tid = a.s === 'cv' ? 'cover' : ui.active;
    mutate('Revert to generated value', st => {
      const scope = tid === 'register' ? 'register' : tid;
      const R = st.edits[scope] && st.edits[scope][a.r];
      if (!R || !Object.prototype.hasOwnProperty.call(R, a.c)) return false;
      delete R[a.c];
    });
  }
  async function revertDoc(tid) {
    const st = G().store(doc());
    const n = editCount(st, tid);
    if (!n) return;
    const ok = await UI.confirm(`Discard ${plural(n, ['manual change', 'manual changes'])} in the ${G().typeById(tid).title.toLowerCase()}? Added rows are deleted and excluded rows come back. You can undo this.`,
      { title: 'Revert to generated document', okLabel: 'Revert', danger: true });
    if (!ok) return;
    mutate(`Revert ${typeShort(tid)}`, s => {
      delete s.edits[tid]; delete s.extra[tid]; delete s.hidden[tid];
      if (tid === 'register') delete s.edits.cover;
      if (tid === 'hazop') delete s.ai.hazop;
    });
  }

  function showOnDrawing(ids) {
    const E = PID.Editor;
    if (!E || !ids || !ids.length) return;
    const ctx = G().context(doc());
    // ids of other sheets are prefixed 'sheetId~id' in the merged model
    const first = ids[0];
    const info = ctx && ctx.sheetOf ? ctx.sheetOf.get(first) : null;
    const raw = ids.map(id => str(id).replace(/^[^~]+~/, ''));
    close();
    setTimeout(() => {
      if (info && !info.active && ctx.multi && PID.Sheets && PID.Sheets.switchTo) safe(() => PID.Sheets.switchTo(info.id));
      const d = doc();
      const here = raw.filter(id => d && d.get(id));
      if (!here.length) { UI.toast('That item is not on the open sheet', { type: 'info' }); return; }
      safe(() => E.select(here));
      if (E.zoomToItems) safe(() => E.zoomToItems(here));
    }, 30);
  }

  /* ==============================================================================================================
   * Menus, commands, init
   * ============================================================================================================ */

  function menuItems(cmd) {
    cmd = cmd || ((command, label, icon) => ({ command, label, icon }));
    return [
      cmd('docs.open', 'Document center…', 'docs'),
      '-',
      cmd('docs.register', 'Cover & document register', 'docs-register'),
      cmd('docs.equipment', 'Equipment datasheets', 'vessel'),
      cmd('docs.instruments', 'Instrument index', 'instrument'),
      cmd('docs.instDatasheets', 'Instrument datasheets', 'docs-sheet'),
      cmd('docs.loops', 'Loop diagrams', 'docs-loop'),
      cmd('docs.valves', 'Valve list', 'valve'),
      cmd('docs.lines', 'Line list', 'pipe'),
      cmd('docs.tieins', 'Tie-in list', 'link'),
      cmd('docs.hazop', 'HAZOP worksheet', 'docs-hazop'),
      '-',
      cmd('docs.enrichHazop', 'Enrich HAZOP with Claude…', 'sparkles'),
      '-',
      cmd('docs.printAll', 'Print package / PDF…', 'printer'),
      cmd('docs.exportXlsx', 'Export package to Excel (.xlsx)', 'sheet-xlsx'),
      cmd('docs.settings', 'Package settings…', 'settings'),
    ];
  }

  /** Shortcut only when nobody else uses it. */
  function freeShortcut(sc) {
    const C = PID.Commands;
    const norm = s => str(s).toLowerCase().replace(/\s+/g, '');
    for (const c of C.all ? C.all() : []) {
      const list = Array.isArray(c.shortcut) ? c.shortcut : c.shortcut ? [c.shortcut] : [];
      if (list.some(s => norm(s) === norm(sc))) return undefined;
    }
    return sc;
  }

  function registerCommands() {
    const C = PID.Commands;
    if (!C) return;
    const has = () => !!doc() && !!G();
    const reg = (name, spec) => { if (!C.has(name)) C.register(name, Object.assign({ group: 'docs', enabled: has }, spec)); };
    reg('docs.open', { label: 'Document center', icon: 'docs', shortcut: freeShortcut('Alt+Shift+O'), run: () => open() });
    const SC = { hazop: 'Alt+Shift+H', lines: 'Alt+Shift+L', instruments: 'Alt+Shift+Y' };
    for (const t of (G() ? G().TYPES : [])) {
      reg(`docs.${t.id}`, { label: t.title, icon: t.icon, shortcut: SC[t.id] ? freeShortcut(SC[t.id]) : undefined, run: () => open(t.id) });
    }
    reg('docs.enrichHazop', { label: 'Enrich HAZOP with Claude', icon: 'sparkles', run: () => enrichHazop() });
    reg('docs.printAll', { label: 'Print document package / PDF', icon: 'printer', run: () => print() });
    reg('docs.exportXlsx', { label: 'Export document package to Excel', icon: 'sheet-xlsx', run: () => exportXLSX() });
    reg('docs.settings', { label: 'Document package settings', icon: 'settings', run: () => settingsDialog() });
  }

  let inited = false;
  function init() {
    if (inited) return true;
    inited = true;
    registerIcons();
    injectCSS();
    registerCommands();
    bus.on('doc:change', () => schedule());
    bus.on('doc:loaded', e => { if (ui.editing && !(e && e.reason === 'sync')) ui.editing = null; schedule(); });
    bus.on('theme:change', () => schedule());
    return true;
  }

  PID.Docs = {
    init, open, close, menuItems, paperHTML, printHTML, print, exportXLSX, exportCSV, csvText, sheetSpec, settingsDialog, docInfoDialog,
    enrichHazop, applyHazop, buildModel, DOC_CSS,
    _ui: ui, _addRow: addRow, _setHidden: setHidden, _hazopPrompt: hazopPrompt, HAZOP_TOOL,
  };
})(window.PID);
