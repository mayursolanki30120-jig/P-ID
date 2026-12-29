/* P&ID Designer — grid.js: PID.Grid (Edit ▸ Edit table…: every item and line as a table; ROADMAP I1)
 * Works like a spreadsheet: select a range, type, Ctrl+Enter fills the selection, Ctrl+D fills down, copy and paste to and
 * from Excel. Every action changes the drawing at once and is one undo step. Rules and columns: grid-lib.js.
 * Only the rows in view exist in the page (fixed row height ROW_H), so that large projects stay quick.
 */
(function (PID) {
  'use strict';

  const L = PID.GridLib, UI = PID.UI;
  const el = (...a) => UI.el(...a);
  const ROW_H = 28, NUM_W = 44;
  const appDoc = () => PID.app && PID.app.doc;
  let open_ = null; // the open table: {refresh, close}

  /** What grid-lib.js needs to know about a drawing: all its sheets, open or not. */
  function context(d) {
    return {
      sheets: PID.Sheets ? PID.Sheets.list(d).map(s => ({ id: s.id, name: s.name, items: s.items, active: s.active })) : [{ id: null, name: 'Sheet 1', items: d.items, active: true }],
      symbolDef: it => d.symbolDef(it), locked: it => PID.isLocked(it, d),
      units: PID.ProcData && PID.ProcData.cfg ? PID.ProcData.cfg(d).units : 'SI',
    };
  }

  /** Write the patches of GridLib.plan to the drawing, on closed sheets too: one undo step. */
  function apply(d, patches, label) {
    const active = context(d).sheets.find(s => s.active) || { id: null }, closed = new Map(), live = [];
    for (const p of patches) {
      if (p.sheetId === active.id) live.push(p);
      else { if (!closed.has(p.sheetId)) closed.set(p.sheetId, []); closed.get(p.sheetId).push(p); }
    }
    for (const [id, list] of closed) {
      const entry = d.data.sheets.list.find(e => e.id === id);
      if (!entry) continue;
      const tmp = new PID.Doc(PID.clone(PID.Sheets.sheetJSON(d, id)), { silent: true }); // the usual rules, e.g. tag <-> loop number
      const done = new Map(tmp.updateMany(list).map(it => [it.id, it]));
      if (!done.size) continue;
      entry.items = entry.items.map(it => done.get(it.id) || it);
      d.dirty = true;
      d.rev++; // lists that remember their rows by revision
    }
    if (live.length) d.updateMany(live);
    return d.commit(label);
  }

  function open(opts = {}) {
    const d0 = appDoc();
    if (!d0 || open_) return null;
    const selected = new Set(PID.Editor && PID.Editor.selection ? PID.Editor.selection : []);
    let view = opts.view || 'lines', tbl = null, rows = [], cols = [], query = '', order = [], sorted = null;
    const sel = { r: 0, c: 0, r1: 0, c1: 0 }; // r, c: the current cell; r1, c1: the other corner of the selection
    let bad = new Map(), editing = null, dragging = false, dlg = null, frame = 0;

    const tabs = el('div', { class: 'grid-tabs', role: 'tablist', 'aria-label': 'What to list' });
    const search = el('input', { class: 'input input-sm grid-search', type: 'search', placeholder: 'Filter rows…', 'aria-label': 'Filter rows' });
    const status = el('div', { class: 'grid-status', role: 'status', 'aria-live': 'polite' });
    const head = el('div', { class: 'grid-head', role: 'row' });
    const lines = el('div', { role: 'presentation' }); // redrawn while scrolling; the input for typing lies beside it, untouched
    const body = el('div', { class: 'grid-body', role: 'presentation' }, lines);
    const box = el('div', { class: 'grid-box', role: 'grid', tabindex: '0', 'aria-label': 'Items', 'aria-multiselectable': 'true' }, head, body);
    const button = (label, title, fn) => { const b = el('button', { type: 'button', class: 'btn btn-sm', title }, label); b.addEventListener('click', () => { fn(); box.focus({ preventScroll: true }); }); return b; };
    const undoB = button('Undo', 'Undo (Ctrl+Z)', () => history('edit.undo')), redoB = button('Redo', 'Redo (Ctrl+Y)', () => history('edit.redo'));
    const downB = button('Fill down', 'Copy the first selected row down (Ctrl+D)', fillDown), showB = button('Show on drawing', 'Close the table and select these items', showItems);

    const range = () => ({ r0: Math.min(sel.r, sel.r1), r1: Math.max(sel.r, sel.r1), c0: Math.min(sel.c, sel.c1), c1: Math.max(sel.c, sel.c1) });
    const say = (text, cls) => { status.textContent = text; status.className = `grid-status ${cls || ''}`; };
    const cellAt = (r, c) => rows[r] && cols[c] && rows[r].cells[cols[c].key];

    /* ---------------------------------------------- content ------------------------------------------------ */

    /** Read the drawing again. The order of the rows stays as it was, so that an edited row does not jump away. */
    function refresh(fresh) {
      const d = appDoc();
      if (!d) { dlg.close(); return; }
      const on = r => rows[r] && rows[r].id, at = [on(sel.r), on(sel.r1)]; // the selection stays on its lines
      tbl = L.table(context(d), view);
      cols = tbl.columns;
      const all = sorted && !fresh ? tbl.rows : sorted ? L.sort(tbl.rows, sorted.key, sorted.dir) : tbl.rows;
      if (fresh) { rows = L.filter(all, query); order = rows.map(r => r.id); } else {
        const by = new Map(tbl.rows.map(r => [r.id, r]));
        // a line that was renumbered is a new row: it takes the place of the old one
        const known = new Set(order), extra = L.filter(tbl.rows.filter(r => !known.has(r.id)), query), out = [];
        for (const id of order) { if (by.has(id)) out.push(by.get(id)); else { const i = extra.findIndex(r => r.items.some(x => (gone.get(id) || []).includes(x.id))); if (i >= 0) out.push(extra.splice(i, 1)[0]); } }
        rows = out.concat(extra);
        order = rows.map(r => r.id);
        const row = (id, i) => { const k = order.indexOf(id); return k < 0 ? i : k; };
        sel.r = row(at[0], sel.r); sel.r1 = row(at[1], sel.r1);
      }
      gone = new Map(rows.map(r => [r.id, r.items.map(x => x.id)]));
      sel.r = PID.clamp(sel.r, 0, Math.max(0, rows.length - 1)); sel.r1 = PID.clamp(sel.r1, 0, Math.max(0, rows.length - 1));
      sel.c = PID.clamp(sel.c, 0, cols.length - 1); sel.c1 = PID.clamp(sel.c1, 0, cols.length - 1);
      const C = PID.Commands, can = n => { const c = C.get(n); return !!c && (!c.enabled || c.enabled()); };
      undoB.disabled = !can('edit.undo'); redoB.disabled = !can('edit.redo');
      box.setAttribute('aria-rowcount', rows.length + 1);
      box.setAttribute('aria-colcount', cols.length);
      drawHead();
      draw();
    }
    let gone = new Map(); // row id -> item ids, at the last refresh

    const widths = () => `${NUM_W}px ${cols.map(c => c.w + 'px').join(' ')}`;
    const total = () => NUM_W + cols.reduce((a, c) => a + c.w, 0);
    function drawHead() {
      head.style.gridTemplateColumns = widths();
      head.style.width = body.style.width = `${total()}px`;
      head.replaceChildren(el('span', { class: 'grid-num', role: 'presentation' }), ...cols.map((c, i) => {
        const dir = sorted && sorted.key === c.key ? sorted.dir : 0;
        const b = el('button', { type: 'button', class: 'grid-sort', tabindex: '-1', title: 'Sort by this column', 'aria-label': `Sort by ${c.label}` }, dir > 0 ? '▲' : dir < 0 ? '▼' : '↕');
        b.addEventListener('mousedown', e => e.stopPropagation());
        b.addEventListener('click', e => { e.stopPropagation(); sorted = { key: c.key, dir: dir > 0 ? -1 : 1 }; refresh(true); box.focus({ preventScroll: true }); });
        const name = c.unit ? `${c.label} (${c.unit})` : c.label;
        const h = el('div', { class: ['grid-th', c.kind === 'ro' ? 'ro' : ''], role: 'columnheader', 'data-col': c.key, title: c.title || name, 'aria-sort': dir > 0 ? 'ascending' : dir < 0 ? 'descending' : 'none' }, el('span', { class: 'truncate' }, name), b);
        h.addEventListener('mousedown', e => { if (e.button) return; e.preventDefault(); if (!finish()) return; Object.assign(sel, { r: 0, r1: Math.max(0, rows.length - 1), c: e.shiftKey ? sel.c : i, c1: i }); box.focus({ preventScroll: true }); draw(); });
        return h;
      }));
    }
    function draw() {
      const top = Math.max(0, Math.floor(box.scrollTop / ROW_H) - 5), n = Math.ceil((box.clientHeight || 600) / ROW_H) + 10, R = range();
      body.style.height = `${rows.length * ROW_H}px`;
      const out = [];
      for (let r = top; r < Math.min(rows.length, top + n); r++) {
        const row = rows[r];
        const line = el('div', { class: ['grid-row', row.locked ? 'locked' : ''], role: 'row', 'aria-rowindex': r + 2, 'data-row': row.id, style: { top: `${r * ROW_H}px`, gridTemplateColumns: widths() } }, el('span', { class: 'grid-num', title: row.locked ? 'Locked: unlock the item or its layer to edit it' : null }, row.locked ? '🔒' : r + 1));
        cols.forEach((c, i) => {
          const x = row.cells[c.key] || { text: '', na: true }, err = bad.get(`${row.id}\n${c.key}`), here = r === sel.r && i === sel.c;
          line.appendChild(el('div', {
            class: ['grid-td', c.mono ? 'mono' : '', c.kind === 'number' ? 'num' : '', x.na || x.ro ? 'ro' : '', x.na ? 'na' : '', x.mixed ? 'mixed' : '', x.dup ? 'dup' : '', err ? 'bad' : '', r >= R.r0 && r <= R.r1 && i >= R.c0 && i <= R.c1 ? 'sel' : '', here ? 'cur' : ''],
            role: 'gridcell', id: here ? 'grid-cur' : null, 'aria-colindex': i + 1, 'aria-selected': String(r >= R.r0 && r <= R.r1 && i >= R.c0 && i <= R.c1), 'aria-readonly': x.na || x.ro ? 'true' : null, 'data-r': r, 'data-c': i, 'data-col': c.key,
            title: err ? `Not changed: ${err}` : x.mixed ? `The pieces of this line differ: ${x.text}` : x.dup ? 'Another item has this tag too' : x.text || null,
          }, x.text.replace(/\n/g, ' ⏎ ')));
        });
        out.push(line);
      }
      if (!rows.length) out.push(el('div', { class: 'grid-empty dim' }, query ? 'No row contains that text.' : 'Nothing of this kind on the drawing.'));
      lines.replaceChildren(...out);
      if (rows.length) box.setAttribute('aria-activedescendant', 'grid-cur'); else box.removeAttribute('aria-activedescendant');
      const n1 = (R.r1 - R.r0 + 1) * (R.c1 - R.c0 + 1);
      downB.disabled = R.r1 === R.r0; showB.disabled = !rows.length;
      count.textContent = rows.length ? `${rows.length} row${rows.length === 1 ? '' : 's'}${n1 > 1 ? ` · ${n1} cells selected` : ''}` : '';
    }
    const count = el('span', { class: 'dim grid-count' });
    const later = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); }); };

    /* ---------------------------------------------- selection ---------------------------------------------- */

    function reveal(r = sel.r1, c1 = sel.c1) {
      const y = r * ROW_H, x = NUM_W + cols.slice(0, c1).reduce((a, c) => a + c.w, 0), hh = head.offsetHeight;
      if (y < box.scrollTop) box.scrollTop = y; else if (y + ROW_H + hh > box.scrollTop + box.clientHeight) box.scrollTop = y + ROW_H + hh - box.clientHeight;
      if (x - NUM_W < box.scrollLeft) box.scrollLeft = x - NUM_W; else if (x + cols[c1].w > box.scrollLeft + box.clientWidth) box.scrollLeft = x + cols[c1].w - box.clientWidth;
    }
    function move(dr, dc, extend) {
      sel.r1 = PID.clamp(sel.r1 + dr, 0, Math.max(0, rows.length - 1)); sel.c1 = PID.clamp(sel.c1 + dc, 0, cols.length - 1);
      if (!extend) { sel.r = sel.r1; sel.c = sel.c1; }
      reveal(); draw();
    }
    const at = e => { const t = e.target.closest ? e.target.closest('.grid-td') : null; return t ? { r: +t.dataset.r, c: +t.dataset.c } : null; };
    body.addEventListener('mousedown', e => {
      const p = at(e);
      if (!p || e.button) return;
      e.preventDefault();
      if (!finish()) return;
      if (e.shiftKey) { sel.r1 = p.r; sel.c1 = p.c; } else Object.assign(sel, { r: p.r, c: p.c, r1: p.r, c1: p.c });
      dragging = true;
      box.focus({ preventScroll: true });
      draw();
    });
    body.addEventListener('mousemove', e => {
      if (!dragging) return;
      if (!(e.buttons & 1)) { dragging = false; return; }
      const p = at(e);
      if (p && (p.r !== sel.r1 || p.c !== sel.c1)) { sel.r1 = p.r; sel.c1 = p.c; draw(); }
    });
    const stop = () => { dragging = false; };
    window.addEventListener('mouseup', stop);
    body.addEventListener('dblclick', e => { if (at(e)) edit(); });
    box.addEventListener('scroll', later);

    /* ---------------------------------------------- changes ------------------------------------------------- */

    /** Edits [{r, c, text}] -> the drawing. Returns true when nothing was refused. */
    function change(list, what, cut) {
      const d = appDoc();
      if (!d) return false;
      const edits = list.filter(x => rows[x.r] && cols[x.c]).map(x => ({ row: rows[x.r].id, key: cols[x.c].key, text: x.text }));
      const p = L.plan(context(d), tbl, edits);
      const first = p.patches.length ? cols[list[0].c].label : '';
      const n = p.cells, name = n === 1 ? `Edit ${first.toLowerCase()}` : `${what}: ${n} cells`;
      if (p.patches.length) apply(d, p.patches, name);
      bad = new Map(p.errors.map(e => [`${e.row}\n${e.key}`, `${e.error}${e.text ? ` (${e.text})` : ''}`]));
      refresh();
      const parts = [];
      if (n) parts.push(`${n} cell${n === 1 ? '' : 's'} changed.`);
      if (p.errors.length) parts.push(`${p.errors.length} not changed: ${p.errors[0].error}${p.errors.length > 1 ? ' …' : '.'}`);
      if (cut) parts.push(`${cut} value${cut === 1 ? '' : 's'} did not fit in the table.`);
      parts.push(...p.notes);
      say(parts.join(' ') || 'Nothing to change.', p.errors.length || cut || p.notes.length ? 'spec-warn' : '');
      return !p.errors.length;
    }
    /** The cells of the selection that can be edited. */
    function cells() {
      const R = range(), out = [];
      for (let r = R.r0; r <= R.r1; r++) for (let c = R.c0; c <= R.c1; c++) { const x = cellAt(r, c); if (x && !x.ro && !x.na) out.push({ r, c }); }
      return out;
    }
    function fillDown() {
      const R = range();
      change(cells().filter(x => x.r > R.r0).map(x => ({ r: x.r, c: x.c, text: cellAt(R.r0, x.c).na ? cellAt(x.r, x.c).text : cellAt(R.r0, x.c).text })), 'Fill down');
    }
    function history(name) { if (finish()) { bad = new Map(); PID.Commands.run(name); } }
    function showItems() {
      const R = range(), items = rows.slice(R.r0, R.r1 + 1).flatMap(r => r.items);
      if (!items.length) return;
      const d = appDoc(), active = PID.Sheets ? PID.Sheets.activeId(d) : null, sheet = items.some(i => i.sheetId === active) ? active : items[0].sheetId;
      dlg.close();
      if (sheet !== active) PID.Sheets.switchTo(sheet);
      const ids = items.filter(i => i.sheetId === sheet).map(i => i.id);
      PID.Editor.select(ids);
      if (PID.Commands.get('view.zoomSelection')) PID.Commands.run('view.zoomSelection');
    }

    /* ---------------------------------------------- typing in a cell --------------------------------------- */

    function edit(text) {
      const col = cols[sel.c], x = cellAt(sel.r, sel.c);
      if (!x || x.ro || x.na || rows[sel.r].locked) { if (x) say(x.ro ? 'This column comes from the drawing and cannot be edited.' : x.na ? 'This item has no such field.' : 'The item or its layer is locked.', 'spec-warn'); return; }
      let input;
      if (col.kind === 'select') {
        input = el('select', { class: 'grid-input', 'aria-label': col.label }, ...(x.mixed || !col.options.some(o => o[1] === x.text) ? [el('option', { value: x.text }, x.text)] : []), ...col.options.map(o => el('option', { value: o[1] }, o[1])));
        input.value = x.text;
        if (text) { const hit = col.options.find(o => o[1].toLowerCase().startsWith(text.toLowerCase())); if (hit) input.value = hit[1]; }
      } else {
        input = el(col.multiline ? 'textarea' : 'input', { class: ['grid-input', col.mono ? 'mono' : ''], 'aria-label': col.label, spellcheck: 'false', autocomplete: 'off', list: col.key === 'spec' && PID.Specs ? PID.Specs.datalistId() : null });
        input.value = text !== undefined ? text : x.text;
      }
      const left = NUM_W + cols.slice(0, sel.c).reduce((a, c) => a + c.w, 0);
      const wrap = el('div', { class: 'grid-edit', style: { top: `${sel.r * ROW_H}px`, left: `${left}px`, width: `${Math.max(col.w, col.multiline ? 260 : 0)}px` } }, input);
      editing = { input, wrap, r: sel.r, c: sel.c, before: x.text };
      input.addEventListener('keydown', onEditKey);
      input.addEventListener('blur', () => { if (editing && editing.input === input && document.hasFocus()) finish(); }); // a click elsewhere
      for (const t of ['mousedown', 'dblclick', 'copy', 'cut', 'paste']) input.addEventListener(t, e => e.stopPropagation());
      body.appendChild(wrap);
      reveal(sel.r, sel.c);
      draw();
      input.focus({ preventScroll: true });
      if (input.select && text === undefined) input.select(); else if (input.setSelectionRange) input.setSelectionRange(input.value.length, input.value.length);
    }
    /** Take the input away, with the focus back on the table when it was there. */
    function endEdit() {
      const e = editing;
      editing = null;
      if (!e) return;
      if (e.input === document.activeElement) box.focus({ preventScroll: true });
      e.wrap.remove();
    }
    /** End typing and store the text. fill: in every selected cell. Returns true when typing has ended. */
    function finish(fill) {
      if (!editing) return true;
      const e = editing;
      const text = e.input.value;
      endEdit();
      if (fill || text !== e.before) change(fill ? cells().map(x => ({ r: x.r, c: x.c, text })) : [{ r: e.r, c: e.c, text }], 'Fill'); else draw();
      return true;
    }
    function onEditKey(e) {
      e.stopPropagation();
      if (e.isComposing) return;
      const done = (dr, dc) => { e.preventDefault(); finish(); Object.assign(sel, { r1: sel.r, c1: sel.c }); box.focus({ preventScroll: true }); move(dr, dc); };
      if (e.key === 'Escape') { e.preventDefault(); endEdit(); draw(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); box.focus({ preventScroll: true }); }
      else if (e.key === 'Enter' && e.altKey && e.target.tagName === 'TEXTAREA') { e.preventDefault(); e.target.setRangeText('\n', e.target.selectionStart, e.target.selectionEnd, 'end'); }
      else if (e.key === 'Enter') done(e.shiftKey ? -1 : 1, 0);
      else if (e.key === 'Tab') done(0, e.shiftKey ? -1 : 1);
    }

    /* ---------------------------------------------- keys and clipboard -------------------------------------- */

    const MOVES = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    box.addEventListener('keydown', e => {
      if (editing || e.target !== box) return;
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), page = Math.max(1, Math.floor(box.clientHeight / ROW_H) - 2);
      const go = (dr, dc) => { e.preventDefault(); e.stopPropagation(); move(dr, dc, e.shiftKey); };
      const act = fn => { e.preventDefault(); e.stopPropagation(); fn(); };
      if (MOVES[e.key]) { const m = MOVES[e.key], far = mod ? 1e6 : 1; go(m[0] * far, m[1] * far); }
      else if (e.key === 'PageDown') go(page, 0);
      else if (e.key === 'PageUp') go(-page, 0);
      else if (e.key === 'Home') go(mod ? -1e6 : 0, -1e6);
      else if (e.key === 'End') go(mod ? 1e6 : 0, 1e6);
      else if (mod && k === 'a') act(() => { Object.assign(sel, { r: 0, c: 0, r1: Math.max(0, rows.length - 1), c1: cols.length - 1 }); draw(); });
      else if (mod && k === 'd') act(fillDown);
      else if (mod && k === 'z') act(() => history(e.shiftKey ? 'edit.redo' : 'edit.undo'));
      else if (mod && k === 'y') act(() => history('edit.redo'));
      else if (e.key === 'Delete' || e.key === 'Backspace') act(() => change(cells().map(x => ({ r: x.r, c: x.c, text: '' })), 'Clear'));
      else if (e.key === 'Enter' || e.key === 'F2') act(() => edit());
      else if (e.key.length === 1 && !mod && !e.altKey && !e.isComposing) act(() => edit(e.key));
    });
    const copy = e => {
      if (e.target !== box && !box.contains(e.target) || editing) return;
      const R = range(), out = [];
      for (let r = R.r0; r <= R.r1; r++) { const line = []; for (let c = R.c0; c <= R.c1; c++) line.push((cellAt(r, c) || { text: '' }).text); out.push(line); }
      e.clipboardData.setData('text/plain', L.toTSV(out));
      e.preventDefault(); e.stopPropagation();
      say(`Copied ${out.length} × ${out[0].length} cells.`);
    };
    const onCopy = e => { if (inside()) copy(e); };
    const onCut = e => { if (inside() && !editing) { copy(e); change(cells().map(x => ({ r: x.r, c: x.c, text: '' })), 'Cut'); } };
    const onPaste = e => {
      if (!inside() || editing || !rows.length) return;
      const text = e.clipboardData.getData('text/plain');
      e.preventDefault(); e.stopPropagation();
      if (!text) return;
      const p = L.place(L.fromTSV(text), range(), rows.length, cols.length);
      const last = p.cells[p.cells.length - 1];
      if (last) { const R = range(); Object.assign(sel, { r: R.r0, c: R.c0, r1: last.r, c1: Math.max(...p.cells.map(x => x.c)) }); }
      change(p.cells, 'Paste', p.cut);
    };
    const inside = () => document.activeElement === box;
    document.addEventListener('copy', onCopy, true); document.addEventListener('cut', onCut, true); document.addEventListener('paste', onPaste, true);

    /* ---------------------------------------------- dialog ------------------------------------------------- */

    function setView(id) {
      if (!finish()) return;
      view = id; sorted = null; bad = new Map();
      Object.assign(sel, { r: 0, c: 0, r1: 0, c1: 0 });
      box.scrollTop = box.scrollLeft = 0;
      tabs.replaceChildren(...L.VIEWS.map(v => {
        const b = el('button', { type: 'button', class: ['grid-tab', v.id === id ? 'active' : ''], role: 'tab', 'aria-selected': String(v.id === id), 'data-view': v.id }, v.label);
        b.addEventListener('click', () => { setView(v.id); box.focus({ preventScroll: true }); });
        return b;
      }));
      refresh(true);
      say('');
    }
    search.addEventListener('input', () => { query = search.value; Object.assign(sel, { r: 0, r1: 0 }); box.scrollTop = 0; refresh(true); });
    const onChange = () => { endEdit(); refresh(); };
    const offs = [PID.bus.on('doc:commit', onChange), PID.bus.on('doc:loaded', onChange), PID.bus.on('history:change', onChange)];
    const onReset = e => { if (e && e.kind === 'reset') Promise.resolve().then(() => open_ && onChange()); };
    offs.push(PID.bus.on('doc:change', onReset));

    // start on what is selected on the drawing
    if (!opts.view && selected.size) {
      const it = d0.get(Array.from(selected)[0]);
      if (it && it.type === 'component') view = L.viewOf(d0.symbolDef(it));
    }
    dlg = UI.modal({
      title: 'Edit table', live: true, width: 1500, className: 'grid-modal', closeOnBackdrop: false,
      body: [
        el('div', { class: 'grid-bar' }, tabs, search, el('span', { class: 'spacer' }), undoB, redoB, downB, showB),
        box,
        el('div', { class: 'grid-foot' }, status, count),
        el('p', { class: 'form-note' }, 'Type to change a cell. Ctrl+Enter puts the text in all selected cells, Ctrl+D fills down, Ctrl+C and Ctrl+V work with Excel. Changes go to the drawing at once, on all sheets.'),
      ],
      buttons: [
        { label: 'Export to Excel', left: true, onClick: () => { PID.Commands.run('excel.export'); return false; } }, { label: 'Import from Excel…', left: true, onClick: () => { PID.Commands.run('excel.import'); return false; } }, // js/excel.js
        { label: 'Close', primary: true }],
      onClose: () => {
        finish();
        open_ = null;
        offs.forEach(f => typeof f === 'function' && f());
        window.removeEventListener('mouseup', stop); window.removeEventListener('resize', later);
        document.removeEventListener('copy', onCopy, true); document.removeEventListener('cut', onCut, true); document.removeEventListener('paste', onPaste, true);
      },
    });
    open_ = { refresh, dlg };
    window.addEventListener('resize', later);
    setView(view);
    const start = selected.size ? rows.findIndex(r => r.items.some(i => selected.has(i.id))) : -1;
    if (start > 0) { sel.r = sel.r1 = start; reveal(); draw(); }
    setTimeout(() => { box.focus({ preventScroll: true }); draw(); }, 0);
    return dlg;
  }

  function init() {
    PID.Commands.register('edit.table', { label: 'Edit table…', icon: 'table', group: 'edit', enabled: () => !!appDoc(), run: () => { open(); } });
  }

  PID.Grid = { init, open, context, apply };
})(window.PID);
