/* P&ID Designer — excel.js: PID.Excel (File ▸ Export / Import ▸ Excel table; ROADMAP G1)
 * Writes the edit table as a workbook, reads a changed workbook back, and shows the changes for review; the accepted ones
 * become one undo step. Rules: excel-lib.js. Writer: docs-xlsx.js. Reader: readWorkbook below (values only).
 */
(function (PID) {
  'use strict';

  const L = PID.ExcelLib, UI = PID.UI;
  const el = (...a) => UI.el(...a);
  const appDoc = () => PID.app && PID.app.doc;
  const MAX_FILE = 30e6, MAX_XML = 150e6, MAX_ROWS = 60000, MAX_COLS = 500;

  /* ---------------------------------------------- reading .xlsx --------------------------------------------- */

  const kids = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
  function xml(text) {
    if (/<!DOCTYPE/i.test(text)) throw new Error('The file contains something that a workbook does not have.');
    const d = new DOMParser().parseFromString(text, 'application/xml');
    if (d.getElementsByTagName('parsererror').length) throw new Error('The workbook is damaged.');
    return d;
  }
  /** Text of a string: its <t> parts without the reading aids (rPh) of Asian texts; _x000D_ is how Excel writes a control character. */
  const textIn = node => kids(node, 't').filter(t => !(t.parentNode && t.parentNode.localName === 'rPh')).map(t => t.textContent).join('').replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  function position(ref) {
    const m = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref || '');
    if (!m) return null;
    let c = 0;
    for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64;
    return { r: +m[2] - 1, c: c - 1 };
  }
  /** Values of all worksheets of an .xlsx file: [{name, rows: [[{t, v} | null]]}]. Formulas give their last result. */
  async function readWorkbook(file) {
    if (file.size > MAX_FILE) throw new Error('The file is too large.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] === 0xD0 && bytes[1] === 0xCF) throw new Error('This is an old .xls file or a workbook with a password. Save it as an .xlsx workbook without a password.');
    let files;
    try {
      files = await PID.Exchange.Zip.read(bytes, { only: n => /^\/?xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/i.test(n), max: MAX_XML });
    } catch (e) { throw new Error(`This is not a readable .xlsx workbook (${e.message}).`); }
    const get = path => { const f = files.find(x => x.name.replace(/^\//, '').toLowerCase() === path.toLowerCase()); return f ? xml(f.text()) : null; };
    const book = get('xl/workbook.xml'), rels = get('xl/_rels/workbook.xml.rels');
    if (!book || !rels) throw new Error('This is not an .xlsx workbook.');
    const target = new Map(kids(rels, 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target') || '']));
    const sst = get('xl/sharedStrings.xml'), shared = sst ? kids(sst, 'si').map(textIn) : [];
    const out = [];
    for (const s of kids(book, 'sheet')) {
      const id = Array.from(s.attributes).find(a => a.localName === 'id' && a.name !== 'id'), t = id && target.get(id.value);
      const sheet = t ? get(t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.\//, '')}`) : null;
      if (!sheet) continue;
      const rows = [];
      let r = -1;
      for (const row of kids(sheet, 'row')) {
        r = +row.getAttribute('r') > 0 ? +row.getAttribute('r') - 1 : r + 1;
        if (r >= MAX_ROWS) throw new Error(`Sheet “${s.getAttribute('name')}” has too many rows.`);
        const cells = [];
        let c = -1;
        for (const x of kids(row, 'c')) {
          const p = position(x.getAttribute('r'));
          c = p ? p.c : c + 1;
          if (c >= MAX_COLS) continue;
          const kind = x.getAttribute('t') || 'n', v = kids(x, 'v')[0], raw = v ? v.textContent : '';
          cells[c] = kind === 'inlineStr' ? { t: 's', v: textIn(x) } : !v ? null
            : kind === 's' ? { t: 's', v: shared[+raw] === undefined ? '' : shared[+raw] } : kind === 'b' ? { t: 'b', v: raw === '1' } : kind === 'e' ? { t: 'e', v: raw }
              : kind === 'n' && raw.trim() !== '' && isFinite(+raw) ? { t: 'n', v: +raw } : { t: 's', v: raw };
        }
        rows[r] = Array.from(cells, x => x || null);
      }
      out.push({ name: s.getAttribute('name') || '', rows: Array.from(rows, x => x || []) });
    }
    return out;
  }

  /* ---------------------------------------------- export ---------------------------------------------------- */

  const projectId = () => (PID.app && PID.app.project && PID.app.project.id) || '';
  const title = d => (PID.app.project && PID.app.project.name) || (d.sheet.titleBlock || {}).title || 'drawing';
  function build() {
    const d = appDoc();
    return L.spec(PID.Grid.context(d), { title: title(d), projectId: projectId(), at: new Date().toISOString() });
  }
  function exportFile() {
    const d = appDoc();
    if (!d) return false;
    const spec = build();
    if (spec.sheets.length < 2) { UI.toast('There are no lines or items to export yet.', { type: 'warn' }); return false; }
    UI.download(`${title(d).replace(/[\\/:*?"<>|]+/g, '_')}-table.xlsx`, PID.XLSX.workbook(spec), PID.XLSX.MIME);
    UI.toast('Change the workbook in Excel, save it, then use File ▸ Import ▸ Excel table. The grey cells cannot be changed.', { type: 'success', timeout: 8000 });
    return true;
  }

  /* ---------------------------------------------- import ---------------------------------------------------- */

  async function importFile(file) {
    const f = file || await UI.pickFile('.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const d = appDoc();
    if (!f || !d) return null;
    let res;
    try { res = L.changes(PID.Grid.context(d), await readWorkbook(f)); } catch (e) { UI.toast(e.message || 'The workbook could not be read.', { type: 'error', timeout: 9000 }); return null; }
    if (!res.ok) { UI.toast('This workbook does not come from File ▸ Export ▸ Excel table, so its rows cannot be matched with the drawing.', { type: 'error', timeout: 9000 }); return null; }
    if (res.meta && res.meta.projectId && projectId() && res.meta.projectId !== projectId()) res.problems.unshift(`The workbook was exported from another project (“${res.meta.title}”).`);
    if (!res.meta) res.problems.unshift('The hidden sheet with the original values is missing, so changes made on the drawing since the export cannot be told apart.');
    if (!res.changes.length && !res.problems.length) { UI.toast('The workbook has no changes.', { type: 'info' }); return null; }
    return review(res, f.name || 'workbook');
  }

  function review(res, name) {
    const list = res.changes.map(c => ({ c, on: !c.error && !c.conflict }));
    const rev = appDoc().rev;
    let dlg = null;
    const sync = () => {
      const n = list.filter(x => x.on).length, b = dlg && dlg.primary;
      if (b) { b.textContent = n ? `Apply ${n} change${n === 1 ? '' : 's'}` : 'Apply'; b.disabled = !n; }
      all.checked = !!n && list.every(x => x.on || x.c.error); all.indeterminate = !!n && !all.checked;
    };
    const all = el('input', { type: 'checkbox', 'aria-label': 'All changes' });
    const boxes = [];
    const rows = list.map(x => {
      const { c } = x, cb = el('input', { type: 'checkbox', 'aria-label': `${c.item}, ${c.field}`, disabled: !!c.error || null });
      cb.checked = x.on;
      cb.addEventListener('change', () => { x.on = cb.checked; sync(); });
      boxes.push([cb, x]);
      const note = c.error || (c.conflict ? `Changed on the drawing since the export (was: ${c.was || 'empty'})` : '');
      return el('tr', { class: c.error ? 'err' : c.conflict ? 'conflict' : '' }, el('td', null, cb), el('td', { class: 'mono' }, c.item), el('td', null, c.field), el('td', { class: 'xl-old' }, c.now || '—'), el('td', { class: 'xl-new' }, c.next || '— (cleared)'), el('td', { class: c.error ? 'spec-err' : 'spec-warn' }, note));
    });
    all.addEventListener('change', () => { for (const [cb, x] of boxes) if (!x.c.error) { x.on = all.checked; cb.checked = x.on; } sync(); });
    const errors = list.filter(x => x.c.error).length, conflicts = list.filter(x => x.c.conflict && !x.c.error).length;
    const sum = [`${list.length} change${list.length === 1 ? '' : 's'} in ${name}.`, conflicts ? `${conflicts} also changed on the drawing: tick ${conflicts === 1 ? 'it' : 'them'} to take the value from Excel.` : '', errors ? `${errors} cannot be used.` : ''].filter(Boolean).join(' ');
    dlg = UI.modal({
      title: 'Changes from Excel', width: 980, className: 'xl-modal',
      body: [
        el('p', { class: 'xl-sum' }, sum),
        res.problems.length ? el('ul', { class: 'xl-problems spec-warn' }, res.problems.map(p => el('li', null, p))) : null,
        list.length ? el('div', { class: 'xl-list' }, el('table', { class: 'tags-table' }, el('thead', null, el('tr', null, el('th', { scope: 'col' }, all), ['Item', 'Field', 'On the drawing', 'In Excel', 'Note'].map(h => el('th', { scope: 'col' }, h)))), el('tbody', null, rows))) : null,
      ].filter(Boolean),
      buttons: [{ label: 'Cancel' }, { label: 'Apply', primary: true, onClick: () => {
        const d = appDoc();
        if (d.rev !== rev) { UI.toast('The drawing has changed meanwhile. Import the workbook again.', { type: 'warn' }); return true; }
        const p = L.patches(PID.Grid.context(d), res, list.filter(x => x.on).map(x => x.c));
        if (p.patches.length && PID.Grid.apply(d, p.patches, `Import from Excel: ${p.cells} change${p.cells === 1 ? '' : 's'}`)) UI.toast(`${p.cells} change${p.cells === 1 ? '' : 's'} from Excel applied.`, { type: 'success', action: { label: 'Undo', onClick: () => PID.Commands.run('edit.undo') } });
        return true;
      } }],
    });
    sync();
    return dlg;
  }

  function init() {
    const enabled = () => !!appDoc();
    PID.Commands.register('excel.export', { label: 'Excel table for editing (.xlsx)', icon: 'table', group: 'file', enabled, run: () => exportFile() });
    PID.Commands.register('excel.import', { label: 'Import Excel table (.xlsx)…', icon: 'table', group: 'file', enabled, run: a => importFile(a && a.file) });
  }

  PID.Excel = { init, build, exportFile, importFile, readWorkbook };
})(window.PID);
