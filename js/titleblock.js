/* P&ID Designer — titleblock.js: PID.TitleBlocks (title block and border templates; ROADMAP B2)
 * Sheets ▸ Title block templates…: choose a template for this sheet or all sheets, keep a library of company and client
 * templates in this browser, import / export them, and draw your own in the designer. Rules: titleblock-lib.js; drawing:
 * sheet.js (drawTemplate, templateLayout). The library is the PID.Store meta value 'titleblock.library'.
 */
(function (PID) {
  'use strict';

  const L = PID.TitleBlockLib, UI = PID.UI, S = PID.svg, MM = PID.MM;
  const el = (...a) => UI.el(...a);
  const KEY = 'titleblock.library', FORMAT = 'pid-designer.title-blocks', LOGO_PX = 800;
  const appDoc = () => PID.app && PID.app.doc;
  const uid = () => PID.uid('tb');
  const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);

  /* ---------------------------------------------- library ---------------------------------------------------- */

  const library = async () => L.normalizeLibrary(await PID.Store.getMeta(KEY), uid);
  /** Change the stored library: fn(lib) edits it in place. Resolves false when it could not be stored. */
  async function change(fn) {
    const lib = await library();
    fn(lib);
    const ok = await PID.Store.setMeta(KEY, L.normalizeLibrary(lib, uid));
    if (ok === null || ok === false) { UI.toast('The template could not be saved in this browser.', { type: 'error' }); return false; }
    return true;
  }
  /** Add a template, or replace the one with its id. */
  const store = t => change(lib => { const i = lib.templates.findIndex(x => x.id === t.id); if (i >= 0) lib.templates[i] = t; else lib.templates.push(t); });
  /** The template new projects start with, or null. */
  async function defaultTemplate() {
    try { const lib = await library(); return lib.templates.concat(L.STARTERS).find(t => t.id === lib.default) || null; } catch (e) { return null; }
  }

  /* ---------------------------------------------- on the drawing --------------------------------------------- */

  const sheetsOf = d => (d.data.sheets && Array.isArray(d.data.sheets.list) ? d.data.sheets.list : []);
  /** How many items lie on the title block or revision table, or outside the border. */
  function covered(d) {
    const l = PID.Sheet.layout(d), f = l.frame, zones = [l.titleBlock, l.revisions].filter(Boolean);
    return d.items.filter(i => { const b = d.itemBounds(i, { label: false }); return b && (zones.some(z => PID.Geom.boxesIntersect(b, z)) || b.x < f.x - 1 || b.y < f.y - 1 || b.x + b.w > f.x + f.w + 1 || b.y + b.h > f.y + f.h + 1); }).length;
  }
  /** Use template t (null = the standard title block) on this sheet, or on all: one undo step. */
  function apply(t, opts = {}) {
    const d = appDoc();
    if (!d) return false;
    const next = t ? L.normalize(t) : null;
    let closed = 0;
    if (opts.all) for (const e of sheetsOf(d)) if (e.sheet && !same(e.sheet.tbTemplate, next)) { if (next) e.sheet.tbTemplate = PID.clone(next); else delete e.sheet.tbTemplate; closed++; }
    if (closed) d.dirty = true;
    const was = covered(d);
    if (!same(d.sheet.tbTemplate, next)) d.setSheet({ tbTemplate: next }); else if (!closed) return false;
    const n = covered(d);
    if (n > was) UI.toast(`${n} item${n === 1 ? ' lies' : 's lie'} on the title block or outside the border now. Move them, or choose a larger sheet.`, { type: 'warn', timeout: 9000, action: { label: 'Show in Check', onClick: () => PID.bus.emit('panel:show', 'check') } });
    return d.commit(`Title block: ${next ? next.name : 'Standard'}${opts.all && sheetsOf(d).length > 1 ? ', all sheets' : ''}`);
  }

  /* ---------------------------------------------- pictures --------------------------------------------------- */

  /** A sheet that shows template t with the data of the open drawing. */
  function sampleSheet(t) {
    const d = appDoc(), sh = PID.clone(d ? d.sheet : PID.Model.defaultSheet());
    return Object.assign(sh, { tbTemplate: t, showTitleBlock: true, showLegend: false, showEquipmentHeader: false, revClouds: [] });
  }
  function sheetPicture(t) {
    const sheet = sampleSheet(t), svg = S('svg', { viewBox: `0 0 ${sheet.width} ${sheet.height}`, class: 'tbt-sheet', 'aria-hidden': 'true' });
    PID.Sheet.render({ sheet }, svg, { shadow: false });
    return svg;
  }

  /** A logo file as a data address; pictures larger than needed are made smaller. */
  async function readLogo(file) {
    let url = await UI.readDataURL(file);
    if (!/^data:image\//.test(url)) throw new Error('That file is not a picture.');
    if (!L.IMAGE.test(url) || url.length > L.MAX.image / 3) {
      const img = new Image();
      await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('That picture cannot be read.')); img.src = url; });
      const w = img.naturalWidth || LOGO_PX, h = img.naturalHeight || LOGO_PX;
      for (let px = Math.min(LOGO_PX, Math.max(w, h)); ; px /= 1.5) {
        const c = document.createElement('canvas'), q = px / Math.max(w, h);
        c.width = Math.max(1, Math.round(w * q)); c.height = Math.max(1, Math.round(h * q));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        url = c.toDataURL('image/png');
        if (url.length <= L.MAX.image) break;
      }
    }
    return url;
  }

  /* ---------------------------------------------- designer --------------------------------------------------- */

  /** Edit a copy of template t0. onSave(t, use) stores it; use = also put it on the drawing. */
  function design(t0, onSave) {
    let t = L.normalize(t0), sel = { r: 0, c: 0 }, undo = [];
    const stage = el('div', { class: 'tbt-stage' }), side = el('div', { class: 'tbt-side' }), whole = el('div', { class: 'tbt-whole' });
    const undoBtn = el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { if (undo.length) { t = undo.pop(); draw(); } } }, 'Undo');
    const cellAt = () => t.rows[sel.r] && t.rows[sel.r].cells[sel.c];

    /** New state. quiet: keep the form that is being typed in. */
    function set(next, at, quiet) {
      if (!same(next, t)) { undo.push(t); if (undo.length > 100) undo.shift(); t = next; }
      if (at) sel = at;
      draw(quiet);
    }
    const setCell = (patch, quiet = true) => set(L.setCell(t, sel.r, sel.c, patch), null, quiet);
    const setT = (patch, quiet = true) => set(L.edit(t, n => { Object.assign(n, patch); }), null, quiet);

    function draw(quiet) {
      sel.r = Math.min(sel.r, t.rows.length - 1);
      sel.c = Math.min(sel.c, t.rows[sel.r].cells.length - 1);
      undoBtn.disabled = !undo.length;
      drawStage();
      whole.replaceChildren(sheetPicture(t));
      if (!quiet) drawSide();
    }

    function drawStage() {
      const back = stage.contains(document.activeElement);
      const g = L.grid(t), W = g.w * MM, H = g.h * MM, m = 4;
      const svg = S('svg', { viewBox: `${-m} ${-m} ${W + 2 * m} ${H + 2 * m}`, 'font-family': 'Arial, Helvetica, sans-serif', class: 'tbt-block' });
      PID.Sheet.drawTemplate(svg, sampleSheet(t), t, { x: 0, y: 0, w: W, h: H }, MM);
      const box = (q, attrs) => S('rect', Object.assign({ x: q.x * MM, y: q.y * MM, width: q.w * MM, height: q.h * MM }, attrs));
      const lines = [];
      for (const q of g.cells) {
        const on = q.r === sel.r && q.c === sel.c;
        const hit = box(q, { class: `tbt-cell${on ? ' on' : ''}`, tabindex: on ? 0 : -1, role: 'button', 'aria-pressed': String(on), 'aria-label': `Row ${q.r + 1}, cell ${q.c + 1}: ${q.cell.caption || q.cell.text || 'empty'}`, 'data-cell': `${q.r}.${q.c}` });
        hit.addEventListener('click', () => { sel = { r: q.r, c: q.c }; draw(); });
        hit.addEventListener('keydown', e => {
          const go = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
          if (!go) return;
          e.preventDefault();
          const r = Math.min(t.rows.length - 1, Math.max(0, sel.r + go[0]));
          sel = { r, c: Math.min(t.rows[r].cells.length - 1, Math.max(0, sel.c + go[1])) };
          draw();
        });
        svg.appendChild(hit);
        if (t.rows[q.r].cells[q.c + 1]) lines.push(line(q, true));
        if (!q.c || q.cell.span === 1) if (!lines.some(x => x.dataset.line === `row.${q.r + q.cell.span - 1}`)) lines.push(line(q, false));
      }
      svg.append(...lines);
      stage.replaceChildren(svg);
      if (back) { const on = svg.querySelector('.tbt-cell.on'); if (on) on.focus(); }
    }
    /** The line right of a cell (across = moves sideways), or the one under its row. */
    function line(q, across) {
      const r = across ? q.r : q.r + q.cell.span - 1, y = q.y + q.h, wide = 6;
      const h = across ? S('rect', { x: (q.x + q.w) * MM - wide / 2, y: q.y * MM, width: wide, height: q.h * MM, class: 'tbt-line x', 'data-line': `cell.${q.r}.${q.c}` })
        : S('rect', { x: 0, y: y * MM - wide / 2, width: L.grid(t).w * MM, height: wide, class: 'tbt-line y', 'data-line': `row.${r}` });
      h.addEventListener('pointerdown', e => {
        e.preventDefault();
        const svg = h.ownerSVGElement, perMm = svg.getBoundingClientRect().width / (svg.viewBox.baseVal.width / MM), from = across ? e.clientX : e.clientY, start = t;
        const move = ev => {
          // whole millimetres
          const d = ((across ? ev.clientX : ev.clientY) - from) / perMm, at = across ? q.x + q.w : start.rows[r].h, by = Math.round(at + d) - at;
          t = across ? L.moveLine(start, q.r, q.c, by) : L.moveRowLine(start, r, by);
          drawStage();
        };
        const up = () => {
          document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
          const end = t; t = start;
          set(end);
        };
        document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
      });
      return h;
    }

    /* the form */
    const field = (label, control, cls) => el('label', { class: ['spec-field', cls || ''] }, el('span', null, label), control);
    const text = (label, value, onInput, o = {}) => {
      const i = el(o.lines ? 'textarea' : 'input', Object.assign({ class: 'input input-sm', 'aria-label': label }, o.lines ? { rows: o.lines } : { type: o.type || 'text' }, o.attrs));
      i.value = value;
      i.addEventListener(o.type === 'number' ? 'change' : 'input', () => { if (o.type !== 'number' || i.value !== '') onInput(o.type === 'number' ? +i.value : i.value); });
      if (o.type === 'number') i.addEventListener('change', () => drawSide());
      return field(label, i, o.cls);
    };
    const number = (label, value, onInput, min, max, step = 1) => text(label, value, onInput, { type: 'number', attrs: { min, max, step } });
    const check = (label, value, onInput) => { const i = el('input', { type: 'checkbox' }); i.checked = value; i.addEventListener('change', () => onInput(i.checked)); return el('label', { class: 'tbt-check' }, i, label); };
    const choose = (label, options, value, onInput) => {
      const s = el('select', { class: 'input input-sm', 'aria-label': label }, options.map(([v, n]) => el('option', { value: v }, n)));
      s.value = value;
      s.addEventListener('change', () => onInput(s.value));
      return field(label, s);
    };
    const btn = (label, fn, o = {}) => el('button', Object.assign({ type: 'button', class: 'btn btn-sm', onClick: fn }, o), label);
    const part = (title, ...kids) => el('div', { class: 'tbt-part' }, el('div', { class: 'spec-sub' }, title), ...kids);

    function drawSide() {
      const c = cellAt(), n = t.rows[sel.r].cells.length, end = n > 1 && (sel.c === 0 || sel.c === n - 1);
      const words = text('Text', c.text, v => setCell({ text: v }), { lines: 2 }), area = words.querySelector('textarea');
      const all = L.FIELDS.concat(t.fields.map(f => [f.key, f.label]), L.AUTO);
      const insert = choose('Insert a field', [['', 'Choose…']].concat(all), '', k => {
        if (!k) return;
        const a = area.selectionStart, b = area.selectionEnd, v = area.value;
        setCell({ text: `${v.slice(0, a)}{${k}}${v.slice(b)}` }, false);
      });
      const margins = t.border.margins;
      side.replaceChildren(
        part(`Cell: row ${sel.r + 1}, cell ${sel.c + 1}`,
          el('div', { class: 'tbt-row' },
            btn('Add cell', () => set(L.addCell(t, sel.r, sel.c), { r: sel.r, c: sel.c + 1 }), { disabled: n >= L.MAX.cells }),
            btn('Add row', () => set(L.addRow(t, sel.r), { r: sel.r + 1, c: 0 }), { disabled: t.rows.length >= L.MAX.rows }),
            btn('Delete', () => set(L.removeCell(t, sel.r, sel.c)), { disabled: t.rows.length === 1 && n === 1 })),
          el('div', { class: 'tbt-row' },
            btn('←', () => set(L.moveCell(t, sel.r, sel.c, -1), { r: sel.r, c: sel.c - 1 }), { disabled: !sel.c, 'aria-label': 'Move cell left' }),
            btn('→', () => set(L.moveCell(t, sel.r, sel.c, 1), { r: sel.r, c: sel.c + 1 }), { disabled: sel.c === n - 1, 'aria-label': 'Move cell right' }),
            btn('Row ↑', () => set(L.moveRow(t, sel.r, -1), { r: sel.r - 1, c: sel.c }), { disabled: !sel.r }),
            btn('Row ↓', () => set(L.moveRow(t, sel.r, 1), { r: sel.r + 1, c: sel.c }), { disabled: sel.r === t.rows.length - 1 })),
          text('Caption', c.caption, v => setCell({ caption: v })),
          c.image ? null : words, c.image ? null : insert,
          el('div', { class: 'tbt-row' },
            btn(c.image ? 'Replace logo…' : 'Logo…', async () => {
              const at = Object.assign({}, sel), f = await UI.pickFile('image/*');
              if (!f) return;
              try { const image = await readLogo(f); set(L.setCell(t, at.r, at.c, { image }), at); } catch (e) { UI.toast(e.message || 'That picture cannot be read.', { type: 'error' }); }
            }),
            c.image ? btn('Remove logo', () => setCell({ image: '' }, false)) : null),
          c.image ? null : el('div', { class: 'spec-grid' }, number('Text height (mm)', c.size, v => setCell({ size: v }), 1, 20, 0.1),
            choose('Align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], c.align, v => setCell({ align: v }))),
          c.image ? null : el('div', { class: 'tbt-row' }, check('Bold', c.bold, v => setCell({ bold: v })), check('Capitals', c.upper, v => setCell({ upper: v })), check('Wrap long text', c.wrap, v => setCell({ wrap: v }))),
          el('div', { class: 'spec-grid' }, number('Row height (mm)', t.rows[sel.r].h, v => set(L.edit(t, x => { x.rows[sel.r].h = v; }), null, true), 3, 100, 0.5),
            end ? number('Rows high', c.span, v => setCell({ span: v }), 1, t.rows.length - sel.r) : null)),
        part('Title block',
          text('Name', t.name, v => setT({ name: v })),
          el('div', { class: 'spec-grid' }, number('Width (mm)', t.width, v => setT({ width: v }), 60, 600), el('div', null, check('Full width of the sheet', t.full, v => setT({ full: v })))),
          el('div', { class: 'spec-sub' }, 'Own fields'),
          t.fields.map((f, i) => el('div', { class: 'tbt-row' },
            (() => { const x = el('input', { class: 'input input-sm', type: 'text', 'aria-label': `Own field ${i + 1}` }); x.value = f.label; x.addEventListener('input', () => set(L.edit(t, n => { n.fields[i].label = x.value; }), null, true)); return x; })(),
            btn('Remove', () => set(L.edit(t, n => { n.fields.splice(i, 1); n.rows.forEach(r => r.cells.forEach(k => { k.text = k.text.split(`{${f.key}}`).join(''); })); })), { 'aria-label': `Remove ${f.label}` }))),
          btn('Add field…', async () => {
            const label = await UI.prompt('Name of the field, for example Contract no.', '', { title: 'Own field' });
            if (label && label.trim()) set(L.edit(t, n => { n.fields.push({ key: L.keyFor(label, n.fields.map(f => f.key)), label: label.trim() }); }));
          }, { disabled: t.fields.length >= L.MAX.fields })),
        part('Revision table',
          el('div', { class: 'spec-grid' },
            choose('Place', [['above', 'Above the title block'], ['left', 'Left of the title block'], ['none', 'None']], t.rev.place, v => setT({ rev: Object.assign({}, t.rev, { place: v }) }, false)),
            t.rev.place === 'above' ? number('Rows at least', t.rev.rows, v => setT({ rev: Object.assign({}, t.rev, { rows: v }) }), 1, 30) : null,
            t.rev.place === 'none' ? null : number('Row height (mm)', t.rev.h, v => setT({ rev: Object.assign({}, t.rev, { h: v }) }), 3, 15, 0.5)),
          t.rev.place === 'none' ? null : Object.keys(L.REV_KEYS).map(key => {
            const i = t.rev.cols.findIndex(x => x.key === key), col = t.rev.cols[i], cols = fn => set(L.edit(t, n => fn(n.rev.cols)));
            const caption = el('input', { class: 'input input-sm', type: 'text', 'aria-label': `Heading of ${key}`, disabled: !col });
            caption.value = col ? col.caption : '';
            caption.addEventListener('input', () => set(L.edit(t, n => { n.rev.cols[i].caption = caption.value; }), null, true));
            const w = el('input', { class: 'input input-sm tbt-w', type: 'number', min: 1, max: 100, 'aria-label': `Width of ${key}`, disabled: !col });
            w.value = col ? col.w : '';
            w.addEventListener('change', () => { if (+w.value > 0) set(L.edit(t, n => { n.rev.cols[i].w = +w.value; }), null, true); });
            const order = Object.keys(L.REV_KEYS), box = check('', !!col, on => cols(l => { if (on) l.splice(l.filter(x => order.indexOf(x.key) < order.indexOf(key)).length, 0, { key, w: 11 }); else if (l.length > 1) l.splice(i, 1); }));
            box.querySelector('input').setAttribute('aria-label', `Show ${key}`);
            return el('div', { class: 'tbt-row tbt-col' }, box, el('span', null, { rev: 'Rev', date: 'Date', description: 'Description', by: 'By', checked: 'Checked', approved: 'Approved' }[key]), caption, w);
          })),
        part('Border',
          check('Own margins', !!margins, v => setT({ border: Object.assign({}, t.border, { margins: v ? [20, 10, 10, 10] : null }) }, false)),
          margins ? el('div', { class: 'tbt-four' }, ['Left', 'Top', 'Right', 'Bottom'].map((n, i) => number(`${n} (mm)`, margins[i], v => setT({ border: Object.assign({}, t.border, { margins: margins.map((m, j) => (j === i ? v : t.border.margins[j])) }) }), 5, 50))) : null,
          el('div', { class: 'spec-grid' }, number('Line (mm)', t.border.line, v => setT({ border: Object.assign({}, t.border, { line: v }) }), 0.1, 2, 0.1),
            el('div', null, check('Centring marks', t.border.centring, v => setT({ border: Object.assign({}, t.border, { centring: v }) }))))));
    }

    const save = use => async () => ((await onSave(t, use)) === false ? false : undefined);
    const m = UI.modal({
      title: 'Title block designer', width: 1120, className: 'tbt-designer', closeOnBackdrop: false,
      body: el('div', { class: 'tbt-main' }, el('div', { class: 'tbt-left' }, stage,
        el('div', { class: 'tbt-row' }, undoBtn, el('span', { class: 'dim small' }, 'Click a cell to edit it. Drag the lines to change widths and heights.')), whole), side),
      buttons: [{ label: 'Cancel' }, { label: 'Save', onClick: save(false) }, { label: 'Save and use here', primary: true, onClick: save(true) }],
    });
    draw();
    return m;
  }

  /* ---------------------------------------------- library dialog --------------------------------------------- */

  let dialog = null;
  async function open() {
    if (dialog || !appDoc()) return dialog;
    const list = el('div', { class: 'tbt-list' });
    const many = sheetsOf(appDoc()).length > 1;
    const btn = (label, fn, o) => el('button', Object.assign({ type: 'button', class: 'btn btn-sm', onClick: fn }, o), label);
    const edit = (t, isNew) => design(isNew ? Object.assign({}, t, { id: uid() }) : t, async (n, use) => {
      if (!(await store(n))) return false;
      if (use) apply(n);
      render();
      return true;
    });
    async function render() {
      const lib = await library(), now = appDoc().sheet.tbTemplate || null, mine = new Set(lib.templates.map(t => t.id));
      const rows = [{ t: null, name: 'Standard' }].concat(L.STARTERS.map(t => ({ t, name: t.name })), lib.templates.map(t => ({ t, name: t.name, own: true })));
      // the one on the sheet may come from another computer, or differ from the one in the library
      const known = rows.find(x => same(x.t, now));
      if (!known) rows.unshift({ t: now, name: now.name, here: true });
      list.replaceChildren(...rows.map(x => {
        const id = x.t ? x.t.id : '', used = known ? x === known : !!x.here;
        return el('div', { class: ['tbt-card', used ? 'on' : ''], 'data-template': x.here ? 'here' : id || 'standard' },
          sheetPicture(x.t),
          el('div', { class: 'tbt-card-main' },
            el('div', null, el('b', null, x.name), used ? el('span', { class: 'spec-badge' }, 'on this sheet') : null, !x.here && lib.default === id ? el('span', { class: 'spec-badge' }, 'for new projects') : null),
            x.here ? el('div', { class: 'dim small' }, mine.has(id) ? 'Differs from the one in your library.' : 'Not in your library yet.') : null,
            el('div', { class: 'tbt-row' },
              used && !many ? null : btn('Use here', () => { apply(x.t); render(); }, { disabled: used }),
              many ? btn('Use on all sheets', () => { apply(x.t, { all: true }); render(); }) : null,
              x.here ? btn('Save to library', async () => { await store(mine.has(id) || !id ? Object.assign({}, x.t, { id: uid() }) : x.t); render(); }) : null,
              x.own ? btn('Edit', () => edit(x.t)) : null,
              x.t && !x.here ? btn(x.own ? 'Copy' : 'Adapt…', () => edit(Object.assign({}, x.t, { name: `${x.name} (copy)` }), true)) : null,
              !x.here && lib.default !== id ? btn('For new projects', async () => { await change(l => { l.default = id; }); render(); }) : null,
              x.own ? btn('Export', () => exportFile([x.t], x.name)) : null,
              x.own ? btn('Delete', async () => { if (await UI.confirm(`Delete the template "${x.name}" from your library? Drawings that use it keep it.`, { title: 'Delete template', okLabel: 'Delete', danger: true })) { await change(l => { l.templates = l.templates.filter(k => k.id !== id); }); render(); } }) : null)));
      }));
    }
    dialog = UI.modal({
      title: 'Title block templates', width: 760, className: 'tbt-modal',
      body: [list, el('p', { class: 'form-note' }, 'Your library is stored in this browser. Export it to use it on another computer. A drawing keeps the template it uses.')],
      buttons: [
        { label: 'Import…', left: true, onClick: async () => { await importFile(); await render(); return false; } },
        { label: 'Export library…', left: true, onClick: async () => { const l = (await library()).templates; if (l.length) exportFile(l, 'title-blocks'); else UI.toast('Your library has no templates yet.'); return false; } },
        { label: 'New template…', onClick: () => { edit(Object.assign({}, L.STARTERS[0], { name: 'New title block' }), true); return false; } },
        { label: 'Close', primary: true },
      ],
      onClose: () => { dialog = null; },
    });
    await render();
    return dialog;
  }

  function exportFile(templates, name) {
    UI.download(`${String(name).replace(/[\\/:*?"<>|]+/g, '_')}.titleblock.json`, JSON.stringify({ format: FORMAT, v: 1, templates }, null, 1), 'application/json');
  }
  /** Add the templates of a file to the library. One with the id of an own template replaces it only when the user agrees. */
  async function importFile(file) {
    const f = file || await UI.pickFile('.json,application/json');
    if (!f) return 0;
    let data;
    try { data = JSON.parse(await UI.readText(f)); } catch (e) { UI.toast('That file is not valid JSON.', { type: 'error' }); return 0; }
    const inc = L.normalizeLibrary(Array.isArray(data) ? { templates: data } : data && data.rows ? { templates: [data] } : data, uid).templates;
    if (!inc.length) { UI.toast('There is no title block template in that file.', { type: 'error' }); return 0; }
    const have = (await library()).templates, clash = inc.filter(t => have.some(x => x.id === t.id && !same(x, t)));
    const replace = !clash.length || await UI.confirm(`Your library already has ${clash.map(t => `"${t.name}"`).join(', ')} in another version. Replace with the one from the file?`, { title: 'Import templates', okLabel: 'Replace', cancelLabel: 'Keep both' });
    const ok = await change(l => {
      for (const t of inc) {
        const i = l.templates.findIndex(x => x.id === t.id);
        if (i < 0) l.templates.push(t); else if (same(l.templates[i], t)) continue; else if (replace) l.templates[i] = t; else l.templates.push(Object.assign({}, t, { id: uid(), name: `${t.name} (imported)` }));
      }
    });
    if (ok) UI.toast(`Imported ${inc.length} title block template${inc.length === 1 ? '' : 's'}.`, { type: 'success' });
    return ok ? inc.length : 0;
  }

  /* ---------------------------------------------- properties panel, start ------------------------------------ */

  /** First rows of the "Title block" section in Properties: the template, and its own fields. */
  function propsRows({ d, row, textInput, setSheet, smallBtn }) {
    const t = d.sheet.tbTemplate;
    const own = ((t && t.fields) || []).map(f => row(f.label, textInput({
      key: `tb.${f.key}`, label: 'Edit title block', get: () => (d.sheet.titleBlock || {})[f.key], set: v => setSheet({ titleBlock: { [f.key]: v } }),
    })));
    return [row('Template', smallBtn(t ? t.name : 'Standard', 'table', () => open(), { key: 'tb.template', title: 'Title block templates…' }))].concat(own);
  }

  function init() {
    PID.Commands.register('sheets.titleBlocks', { label: 'Title block templates…', icon: 'table', group: 'sheets', enabled: () => !!appDoc(), run: () => { open(); } });
  }

  PID.TitleBlocks = { init, open, design, apply, library, store, defaultTemplate, importFile, propsRows, KEY };
})(window.PID);
