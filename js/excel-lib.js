/* P&ID Designer — excel-lib.js: PID.ExcelLib (Excel round trip of the edit table; no DOM; ROADMAP G1).
 * spec(ctx, info)       -> workbook for PID.XLSX.workbook: one sheet per view of grid-lib.js, plus a hidden sheet with the
 *                          exported texts ("the original").
 * changes(ctx, sheets)  -> what the user changed in Excel. A cell counts as changed when it differs from the original, not
 *                          from the drawing; when the drawing has changed there as well, it is a conflict.
 * Rows are found by the key in column A: an item id, or line:NUMBER. Columns are found by their heading, so that they can
 * be moved or deleted. Rows are never added or deleted. sheets = [{name, rows: [[{t: 'n'|'s'|'b'|'e', v} | null]]}].
 */
(function (PID) {
  'use strict';

  const G = PID.GridLib;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const VIEWS = G.VIEWS.filter(v => v.id !== 'pieces');
  const MAGIC = 'pid-designer-excel', ORIGINAL = '_original';
  const KEY = v => `Key: ${v}`;
  const heading = c => (c.unit ? `${c.label} (${c.unit})` : c.label);
  const clean = t => str(t).replace(/\r\n?/g, '\n').trim();
  const plainNumber = t => /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(t);

  /** Heading -> column. Columns that share a heading show their field name too, so that they are never mixed up. */
  const headings = columns => new Map(columns.map(c => [columns.some(x => x !== c && heading(x) === heading(c)) ? `${heading(c)} [${c.key}]` : heading(c), c]));

  /** info = {title, projectId, at}. */
  function spec(ctx, info = {}) {
    const sheets = [], original = [[MAGIC, 1, str(info.projectId), str(info.title), str(info.at), ctx.units]];
    for (const v of VIEWS) {
      const t = G.table(ctx, v.id);
      if (!t.rows.length) continue;
      const heads = Array.from(headings(t.columns));
      const rows = [{ h: 30, cells: [{ v: KEY(v.id), s: 'head' }].concat(heads.map(([h]) => ({ v: h, s: 'head' }))) }];
      for (const r of t.rows) {
        rows.push([{ v: r.id, s: 'ro' }].concat(t.columns.map(c => {
          const x = r.cells[c.key];
          if (x.na || x.ro || r.locked) return { v: x.text, s: 'ro', t: 's' };
          return c.kind === 'number' && plainNumber(x.text) ? { v: +x.text, s: 'number', t: 'n' } : { v: x.text, s: c.kind === 'number' ? 'number' : 'text', t: 's' };
        })));
        const cells = {};
        for (const c of t.columns) { const x = r.cells[c.key]; if (!x.na && !x.ro && x.text) cells[c.key] = clean(x.text); }
        original.push([v.id, r.id, JSON.stringify(cells), r.items.map(i => i.id).join(' ')]);
      }
      const last = rows.length - 1;
      sheets.push({
        name: v.label, rows, cols: [6].concat(t.columns.map(c => Math.round(c.w / 7))), freeze: { row: 1, col: 2 }, autoFilter: { r: 0, c: 0, r2: last, c2: t.columns.length }, landscape: true, printTitleRows: [0, 0],
        validations: t.columns.map((c, i) => ({ c, i: i + 1 })).filter(x => x.c.kind === 'select').map(x => ({ range: { r: 1, c: x.i, r2: last, c2: x.i }, list: x.c.options.map(o => o[1]).filter(Boolean) })),
      });
    }
    return { title: str(info.title), sheets: sheets.concat([{ name: ORIGINAL, rows: original.map(r => r.map(v => ({ v: str(v), t: 's' }))), hidden: true }]) };
  }

  /** A cell of the workbook as the text the edit table would show. */
  function textOf(cell, col) {
    if (!cell) return '';
    if (cell.t === 'b') return cell.v ? 'Yes' : 'No';
    if (cell.t === 'n') return col.kind === 'number' ? PID.fmt(cell.v, col.q ? 3 : 6) : String(+(+cell.v).toPrecision(15));
    return clean(cell.v);
  }
  const plain = c => (c ? clean(c.v) : '');

  /**
   * -> {ok, meta, tables: {view: table}, changes: [{view, row, key, item, field, now, next, was, conflict, error}], problems: [text]}
   * now = on the drawing, next = in Excel, was = when it was exported. ok is false when the file is not one of ours.
   */
  function changes(ctx, sheets) {
    const problems = [], out = [], tables = {};
    const orig = sheets.find(s => s.rows[0] && plain(s.rows[0][0]) === MAGIC);
    const meta = orig ? { projectId: plain(orig.rows[0][2]), title: plain(orig.rows[0][3]), at: plain(orig.rows[0][4]), units: plain(orig.rows[0][5]) } : null;
    const was = new Map();
    for (const r of orig ? orig.rows.slice(1) : []) {
      try { was.set(`${plain(r[0])}\n${plain(r[1])}`, { cells: JSON.parse(plain(r[2])), ids: plain(r[3]).split(' ') }); } catch (e) { problems.push('A row of the hidden sheet is damaged; its values are compared with the drawing.'); }
    }
    const c2 = Object.assign({}, ctx, { units: meta && meta.units === 'US' ? 'US' : meta ? 'SI' : ctx.units }); // the units the file was written in
    let known = 0;
    for (const sh of sheets) {
      if (sh === orig || !sh.rows.length) continue;
      const at = (sh.rows[0] || []).findIndex(c => /^Key: \w+$/.test(plain(c)));
      const view = at >= 0 && VIEWS.find(v => KEY(v.id) === plain(sh.rows[0][at]));
      if (!view) { problems.push(`Sheet “${sh.name}” was not read: its first row has no “Key” column.`); continue; }
      known++;
      if (tables[view.id]) { problems.push(`Sheet “${sh.name}” was not read: there are two sheets with ${view.label.toLowerCase()}.`); continue; }
      const t = tables[view.id] = G.table(c2, view.id), heads = headings(t.columns), rows = new Map(t.rows.map(r => [r.id, r])), byItem = new Map();
      for (const r of t.rows) for (const i of r.items) byItem.set(i.id, r);
      const cols = [], extra = [];
      sh.rows[0].forEach((c, i) => {
        if (i === at || !plain(c)) return;
        const col = heads.get(plain(c));
        if (!col || cols.some(x => x.col === col)) extra.push(plain(c)); else if (col.kind !== 'ro') cols.push({ i, col });
      });
      if (extra.length) problems.push(`${view.label}: ${extra.length === 1 ? 'column' : 'columns'} ${extra.map(x => `“${x}”`).join(', ')} not read.`);
      const seen = new Set(), found = [];
      let noKey = 0, gone = 0, twice = 0;
      for (const cells of sh.rows.slice(1)) {
        const key = plain(cells[at]);
        if (!key) { if (cells.some(c => plain(c))) noKey++; continue; }
        if (seen.has(key)) { twice++; continue; }
        seen.add(key);
        const base = was.get(`${view.id}\n${key}`);
        // a line that got another number on the drawing since the export is found by its pieces
        const row = rows.get(key) || (base ? base.ids.map(id => byItem.get(id)).find(Boolean) : null);
        if (!row) { gone++; continue; }
        const item = (row.cells.tag || row.cells.lineNo).text || (row.cells._type || {}).text || 'Line without a number';
        for (const { i, col } of cols) {
          const x = row.cells[col.key];
          if (x.na && !plain(cells[i])) continue;
          const now = clean(x.text), next = textOf(cells[i], col), before = base ? str(base.cells[col.key]) : now;
          if (next === before || next === now) continue;
          const c = { view: view.id, row: row.id, key: col.key, item, field: col.title || col.label, now, next, was: before, conflict: before !== now, error: '' };
          if (x.na) c.error = 'This item has no such field';
          else if (cells[i] && cells[i].t === 'e') c.error = `The cell holds an Excel error (${next})`;
          found.push(c);
        }
      }
      if (noKey) problems.push(`${view.label}: ${noKey} row${noKey === 1 ? '' : 's'} without a key not read. New items cannot be made in Excel.`);
      if (twice) problems.push(`${view.label}: ${twice} row${twice === 1 ? ' has' : 's have'} a key that is there already; only the first row was read.`);
      if (gone) problems.push(`${view.label}: ${gone} item${gone === 1 ? ' is' : 's are'} no longer on the drawing.`);
      // the checks of the edit table
      const p = G.plan(c2, t, found.filter(c => !c.error).map(c => ({ row: c.row, key: c.key, text: c.next })));
      for (const e of p.errors) { const c = found.find(f => f.row === e.row && f.key === e.key); if (c) c.error = e.error; }
      problems.push(...p.notes);
      out.push(...found);
    }
    return { ok: known > 0, meta, units: c2.units, tables, changes: out, problems };
  }

  /** Patches for the accepted changes, for PID.Grid.apply. */
  function patches(ctx, result, accepted) {
    const c2 = Object.assign({}, ctx, { units: result.units }), byId = new Map();
    let cells = 0;
    for (const view of Object.keys(result.tables)) {
      const p = G.plan(c2, result.tables[view], accepted.filter(c => c.view === view && !c.error).map(c => ({ row: c.row, key: c.key, text: c.next })));
      cells += p.cells;
      for (const x of p.patches) byId.set(x.id, x);
    }
    return { patches: Array.from(byId.values()), cells };
  }

  PID.ExcelLib = { VIEWS, ORIGINAL, spec, changes, patches };
})(window.PID);
