/* P&ID Designer — grid-lib.js: PID.GridLib (the "Edit table" of all items as rows and columns; no DOM; ROADMAP I1).
 * table(ctx, view)   -> {view, columns, rows}. A row is an item, or a whole line (all pieces with the same line number).
 * plan(ctx, table, edits) -> what a set of cell edits changes: {patches: [{sheetId, id, patch}], cells, errors, notes}.
 * ctx = {sheets: [{id, name, items}], symbolDef(item), locked(item), units: 'SI' | 'US'}.
 * Cells are texts, as shown, copied and pasted; an edit whose text is the shown text changes nothing. The Excel round
 * trip (G1) can use the same two functions.
 */
(function (PID) {
  'use strict';

  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = v => str(v).trim().toUpperCase();
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const MIXED = ' | ';

  const VIEWS = [
    { id: 'lines', label: 'Lines' }, { id: 'pieces', label: 'Line pieces' }, { id: 'equipment', label: 'Equipment' }, { id: 'valves', label: 'Valves and fittings' },
    { id: 'instruments', label: 'Instruments' }, { id: 'other', label: 'Other symbols' },
  ];
  const isLines = view => view === 'lines' || view === 'pieces';
  const viewOf = def => (def.instrument ? 'instruments' : def.equipment ? 'equipment' : def.inline ? 'valves' : 'other');

  /* ---------------------------------------------- columns -------------------------------------------------- */

  const optionsOf = f => (f.options || []).map(o => (Array.isArray(o) ? [o[0], str(o[1])] : isObj(o) ? [o.value, str(o.label || o.value)] : [o, str(o)]));
  const YESNO = [[true, 'Yes'], [false, 'No']];

  const SHORT = { opP: 'Oper. P', opT: 'Oper. T', designP: 'Design P', designT: 'Design T', designTmin: 'Min. design T', designPmin: 'Min. design P', testP: 'Test P', insThk: 'Insul. thk.', traceT: 'Tracing T', pwht: 'PWHT' };
  function lineColumns(units) {
    const U = PID.ProcCalc && PID.ProcCalc.Units, LD = PID.LineDataLib;
    const types = PID.LineTypes.order.filter(k => PID.LineTypes[k] && PID.LineTypes[k].group === 'process').map(k => [k, PID.LineTypes[k].name]);
    const text = (key, label, w) => ({ key, label, kind: 'text', w, prop: true });
    return [
      { key: 'lineNo', label: 'Line no.', kind: 'text', w: 130, mono: true }, { key: 'lineType', label: 'Line type', kind: 'select', options: types, w: 120, required: true },
      text('size', 'Size', 70), text('spec', 'Spec', 70), text('fluid', 'Fluid', 140), text('insulation', 'Insulation', 80),
    ].concat(LD.FIELDS.map(f => (f.q ? { key: f.key, label: SHORT[f.key] || f.label, title: f.label, kind: 'number', q: f.q, unit: U ? U.unit(f.q, units) : '', w: /^design.min/.test(f.key) ? 145 : 120, prop: true }
      : { key: f.key, label: SHORT[f.key] || f.label, title: f.label, kind: 'select', options: [['', '']].concat(f.options), w: 110, prop: true })),
    [{ key: '_ends', label: 'Connects', kind: 'ro', w: 170 }, { key: '_sheet', label: 'Sheet', kind: 'ro', w: 100 }]);
  }
  function fieldColumn(f) {
    const kind = f.type === 'select' ? 'select' : f.type === 'checkbox' ? 'select' : f.type === 'number' ? 'number' : 'text';
    return { key: f.key, label: f.label || f.key, kind, options: f.type === 'checkbox' ? YESNO : f.type === 'select' ? optionsOf(f) : undefined, multiline: f.type === 'textarea', prop: true, w: f.type === 'textarea' ? 200 : 120 };
  }
  /** Tag, type, description and every field that the symbols of the rows have. */
  function itemColumns(defs) {
    const cols = [{ key: 'tag', label: 'Tag', kind: 'text', w: 100, mono: true }, { key: '_type', label: 'Type', kind: 'ro', w: 160 }, { key: 'desc', label: 'Description', kind: 'text', multiline: true, w: 180 }];
    const have = new Set();
    for (const def of defs) for (const f of def.fields || []) {
      if (!f || !f.key || f.type === 'color' || have.has(f.key)) continue;
      have.add(f.key);
      cols.push(fieldColumn(f));
    }
    return cols.concat([{ key: '_sheet', label: 'Sheet', kind: 'ro', w: 100 }]);
  }

  /* ---------------------------------------------- rows ----------------------------------------------------- */

  /** The column as it applies to one item: its own field of that key (options can differ), or null. */
  function fieldFor(ctx, it, col) {
    if (it.type === 'pipe' || !col.prop) return col;
    const f = ((ctx.symbolDef(it) || {}).fields || []).find(x => x && x.key === col.key);
    return f ? fieldColumn(f) : null;
  }
  const raw = (it, col, f) => {
    const v = col.prop ? (it.props || {})[col.key] : it[col.key];
    return v === undefined && f && f.options === YESNO ? false : v;
  };
  const same = (a, b) => a === b || ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === ''));

  function show(v, col, units) {
    if (v === null || v === undefined || v === '') return '';
    if (col.kind === 'select') { const o = (col.options || []).find(x => x[0] === v); return o ? o[1] : str(v); }
    if (col.q && typeof v === 'number') { const U = PID.ProcCalc && PID.ProcCalc.Units; return PID.fmt(U ? U.to(col.q, v, units) : v, 3); }
    return typeof v === 'number' ? PID.fmt(v, 6) : isObj(v) ? '' : str(v);
  }
  /** {text, na, mixed} of a column over the items of a row. */
  function cell(ctx, items, col) {
    const texts = [];
    let na = true;
    for (const { it } of items) {
      const f = fieldFor(ctx, it, col);
      if (!f) continue;
      na = false;
      const t = show(raw(it, col, f), f, ctx.units);
      if (t && !texts.includes(t)) texts.push(t);
    }
    return { text: texts.join(MIXED), na, mixed: texts.length > 1 };
  }

  function table(ctx, view) {
    const groups = new Map(), names = new Map(), defs = new Map(), tags = new Map();
    for (const sh of ctx.sheets) {
      for (const it of sh.items || []) {
        if (!it) continue;
        if (it.type === 'component') { names.set(it.id, it); if (up(it.tag)) tags.set(up(it.tag), (tags.get(up(it.tag)) || 0) + 1); }
        if (isLines(view)) {
          const lt = it.type === 'pipe' && PID.LineTypes[it.lineType];
          if (!lt || lt.group !== 'process' || it.lineType === 'connection') continue;
          const k = view === 'lines' && up(it.lineNo) ? `line:${up(it.lineNo)}` : it.id;
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push({ it, sheet: sh });
        } else if (it.type === 'component') {
          const def = ctx.symbolDef(it) || {};
          if (viewOf(def) !== view) continue;
          defs.set(def.id, def);
          groups.set(it.id, [{ it, sheet: sh }]);
        }
      }
    }
    const columns = isLines(view) ? lineColumns(ctx.units) : itemColumns(defs.values());
    const nameOf = id => { const c = names.get(id); return c ? str(c.tag).trim() || str((c.props || {}).text || (c.props || {}).ref).trim() : ''; };
    const rows = [];
    for (const [id, items] of groups) {
      const cells = {};
      for (const col of columns) if (col.kind !== 'ro') cells[col.key] = cell(ctx, items, col);
      if (cells.tag && tags.get(up(cells.tag.text)) > 1) cells.tag.dup = true;
      const ro = t => ({ text: t, ro: true });
      cells._sheet = ro(Array.from(new Set(items.map(x => x.sheet.name))).join(', '));
      if (isLines(view)) {
        const ends = [];
        for (const { it } of items) for (const e of [it.from, it.to]) { const n = e && nameOf(e.item); if (n && !ends.includes(n)) ends.push(n); }
        cells._ends = ro(ends.join(', '));
      } else cells._type = ro(str((ctx.symbolDef(items[0].it) || {}).name));
      rows.push({ id, items: items.map(x => ({ id: x.it.id, sheetId: x.sheet.id })), cells, locked: items.some(x => ctx.locked && ctx.locked(x.it)) });
    }
    return { view, columns, rows: sort(rows, isLines(view) ? 'lineNo' : 'tag', 1) };
  }
  /** Rows sorted by a column; numbers in texts count as numbers, empty cells come last. */
  function sort(rows, key, dir) {
    const t = r => str((r.cells[key] || {}).text);
    return rows.slice().sort((a, b) => (t(a) ? 0 : 1) - (t(b) ? 0 : 1) || dir * t(a).localeCompare(t(b), undefined, { numeric: true, sensitivity: 'base' }));
  }
  const filter = (rows, q) => {
    const words = up(q).split(/\s+/).filter(Boolean);
    return words.length ? rows.filter(r => { const all = up(Object.values(r.cells).map(c => c.text).join('\n')); return words.every(w => all.includes(w)); }) : rows;
  };

  /* ---------------------------------------------- edits ---------------------------------------------------- */

  /** A typed or pasted text as a value for a column. -> {value} or {error}. */
  function parse(col, text, units) {
    const t = str(text).replace(/\r\n?/g, '\n').trim();
    const LD = PID.LineDataLib;
    if (col.kind === 'select') {
      const o = (col.options || []).find(x => x[1].toLowerCase() === t.toLowerCase()) || (col.options || []).find(x => str(x[0]).toLowerCase() === t.toLowerCase());
      if (o) return { value: o[0] };
      if (col.options === YESNO) return /^(y|x|1|on|true)$/i.test(t) ? { value: true } : /^(n|0|off|false|)$/i.test(t) ? { value: false } : { error: 'Enter Yes or No' };
      if (LD && LD.BY_KEY[col.key]) { const v = LD.parse(col.key, t); if (v !== null) return { value: v }; }
      return { error: t ? `“${t}” is not one of: ${(col.options || []).map(x => x[1]).filter(Boolean).join(', ')}` : 'This cell cannot be empty' };
    }
    if (col.kind === 'number') {
      if (!t) return { value: null };
      if (col.q && LD) {
        const plain = /^[-+−]?\d+(?:[.,]\d+)?$/.test(t), v = LD.parse(col.key, plain ? `${t} ${col.unit}` : t);
        if (v !== null && v !== '') return { value: v };
      } else if (isFinite(+t.replace(',', '.'))) return { value: +t.replace(',', '.') };
      return { error: `“${t}” is not a number${col.unit ? ` in ${col.unit}` : ''}` };
    }
    return { value: col.multiline ? t : t.replace(/\s*\n\s*/g, ' ') };
  }

  /**
   * What edits = [{row, key, text}] (row = row id) change. Cells that already show the text, read-only cells and cells
   * that do not exist for an item are passed over. errors: [{row, key, text, error}]; notes: texts for the user.
   */
  function plan(ctx, tbl, edits) {
    const rows = new Map(tbl.rows.map(r => [r.id, r])), cols = new Map(tbl.columns.map(c => [c.key, c])), byItem = new Map(), errors = [], notes = [];
    for (const sh of ctx.sheets) for (const it of sh.items || []) if (it) byItem.set(it.id, it);
    const patches = new Map();
    let cells = 0;
    const lineNos = new Set(isLines(tbl.view) ? Array.from(byItem.values()).filter(i => i.type === 'pipe').map(i => up(i.lineNo)).filter(Boolean) : []);
    for (const e of edits) {
      const row = rows.get(e.row), col = cols.get(e.key), c = row && row.cells[e.key];
      if (!c || !col || col.kind === 'ro' || c.na || str(e.text).trim() === c.text.trim()) continue;
      const fail = error => errors.push({ row: e.row, key: e.key, text: str(e.text), error });
      if (row.locked) { fail('The item or its layer is locked'); continue; }
      let hit = 0, bad = null;
      const list = [];
      for (const { id, sheetId } of row.items) {
        const it = byItem.get(id), f = it && fieldFor(ctx, it, col);
        if (!f) continue;
        const r = parse(f, e.text, ctx.units);
        if (r.error) { bad = r.error; break; }
        const def = it.type === 'component' ? ctx.symbolDef(it) || {} : null;
        if (e.key === 'tag' && def.instrument && !/^[A-Za-z]+\s*-?\s*\S+/.test(r.value)) { bad = 'An instrument tag needs letters and a loop number, e.g. FIC-101'; break; }
        if (!same(raw(it, col, f), r.value)) list.push({ id, sheetId, value: r.value });
      }
      if (bad) { fail(bad); continue; }
      for (const { id, sheetId, value } of list) {
        if (!patches.has(id)) patches.set(id, { sheetId, id, patch: {} });
        const p = patches.get(id).patch;
        if (col.prop) (p.props = p.props || {})[e.key] = value; else p[e.key] = value;
        hit++;
      }
      if (!hit) continue;
      cells++;
      if (e.key === 'lineNo' && lineNos.has(up(e.text)) && up(e.text) !== up(c.text) && row.id !== `line:${up(e.text)}`) notes.push(`Line ${str(e.text).trim()} exists already: the lines now share that number.`);
    }
    return { patches: Array.from(patches.values()), cells, errors, notes: Array.from(new Set(notes)) };
  }

  /* ---------------------------------------------- clipboard ------------------------------------------------ */

  /** A spreadsheet must not run a drawing text as a formula: such texts get a ' in front, taken off again on pasting. */
  const guard = t => (/^[=+@]|^-(?!\d)/.test(t) ? `'${t}` : t);
  const unguard = t => (/^'[=+@-]/.test(t) ? t.slice(1) : t);
  const toTSV = matrix => matrix.map(r => r.map(v => { const t = guard(str(v)); return /[\t\n\r"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }).join('\t')).join('\r\n');
  function fromTSV(text) {
    const s = str(text).replace(/\r\n?/g, '\n'), out = [[]];
    let i = 0;
    while (i <= s.length) {
      let v = '';
      if (s[i] === '"') { // a quoted cell; an unfinished quote is ordinary text
        let j = i + 1, q = '';
        while (j < s.length && !(s[j] === '"' && s[j + 1] !== '"')) { if (s[j] === '"') j++; q += s[j++]; }
        if (j < s.length && (j + 1 >= s.length || s[j + 1] === '\t' || s[j + 1] === '\n')) { v = q; i = j + 1; }
        else { while (i < s.length && s[i] !== '\t' && s[i] !== '\n') v += s[i++]; }
      } else while (i < s.length && s[i] !== '\t' && s[i] !== '\n') v += s[i++];
      out[out.length - 1].push(unguard(v));
      if (i >= s.length) break;
      if (s[i] === '\n') { if (i === s.length - 1) break; out.push([]); }
      i++;
    }
    return out;
  }
  /**
   * Where a pasted matrix goes. sel = {r0, c0, r1, c1} in a grid of nr × nc cells. One value fills the selection; a
   * selection that is a multiple of the matrix is tiled; otherwise it starts at the first cell and may go past the
   * selection. -> {cells: [{r, c, text}], cut: how many values did not fit}
   */
  function place(matrix, sel, nr, nc) {
    const mr = matrix.length, mc = Math.max(...matrix.map(r => r.length)), sr = sel.r1 - sel.r0 + 1, sc = sel.c1 - sel.c0 + 1;
    const h = sr % mr === 0 ? sr : mr, w = sc % mc === 0 ? sc : mc, cells = [];
    let cut = 0;
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) {
      const text = matrix[i % mr][j % mc];
      if (text === undefined) continue;
      if (sel.r0 + i < nr && sel.c0 + j < nc) cells.push({ r: sel.r0 + i, c: sel.c0 + j, text }); else cut++;
    }
    return { cells, cut };
  }

  PID.GridLib = { VIEWS, table, sort, filter, parse, plan, toTSV, fromTSV, place, viewOf, isLines };
})(window.PID);
