// PID.GridLib: the edit table's rows, columns, edits and clipboard (ROADMAP I1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION, 'js/procdata-lib.js', 'js/specs-lib.js', 'js/linedata-lib.js', 'js/grid-lib.js');
const L = PID.GridLib;
const plain = v => JSON.parse(JSON.stringify(v));
const pipe = (id, lineNo, props, o) => Object.assign({ id, type: 'pipe', lineType: 'process', lineNo, props: props || {} }, o);
const comp = (id, symbol, tag, props, o) => Object.assign({ id, type: 'component', symbol, tag, desc: '', props: props || {} }, o);
const setup = (units = 'SI') => {
  const s1 = [pipe('a1', 'L-1', { size: '50', designP: 10, spec: 'A1' }, { to: { item: 'pu' } }), pipe('a2', 'l-1', { size: '50', spec: 'B1' }), pipe('u1', ''), pipe('u2', ''), pipe('sig', 'S-9', {}, { lineType: 'electric' }),
    comp('pu', 'pump.centrifugal', 'P-101', { service: 'FEED' }), comp('gv', 'valve.gate', 'V-10', { nc: true }), comp('gv2', 'valve.gate', 'v-2', {}), comp('fic', 'inst.field', 'FIC-101', { fn: 'FIC', loop: '101', loc: 'field' })];
  const s2 = [pipe('b1', 'L-1', { size: '80' }), pipe('b2', 'L-2', { size: '25' }, { locked: true }), comp('pu2', 'pump.centrifugal', 'P-101')];
  return { sheets: [{ id: 's1', name: 'One', items: s1 }, { id: 's2', name: 'Two', items: s2 }], symbolDef: it => PID.Symbols.get(it.symbol), locked: it => !!it.locked, units };
};
const run = (view, edits, units) => { const ctx = setup(units), t = L.table(ctx, view); return Object.assign({ t }, plain(L.plan(ctx, t, edits.map(([row, key, text]) => ({ row, key, text }))))); };
const row = (t, id) => t.rows.find(r => r.id === id);

test('the symbols used here exist', () => { for (const s of ['pump.centrifugal', 'valve.gate', 'inst.field']) assert.ok(PID.Symbols.get(s), s); });

test('a line is one row for all its pieces on all sheets; pieces can be listed too', () => {
  const t = L.table(setup(), 'lines'), l1 = row(t, 'line:L-1');
  assert.deepEqual(plain(t.rows.map(r => r.id)), ['line:L-1', 'line:L-2', 'u1', 'u2']); // no signal; without a number last
  assert.deepEqual(plain(l1.items), [{ id: 'a1', sheetId: 's1' }, { id: 'a2', sheetId: 's1' }, { id: 'b1', sheetId: 's2' }]);
  assert.deepEqual([l1.cells.size.text, l1.cells.size.mixed, l1.cells.designP.text, l1.cells.designP.mixed, l1.cells._ends.text, l1.cells._sheet.text], ['50 | 80', true, '10', false, 'P-101', 'One, Two']);
  assert.equal(L.table(setup(), 'pieces').rows.length, 6);
});

test('items: their own columns, cells that do not exist, tags used twice', () => {
  const v = L.table(setup(), 'valves');
  assert.deepEqual(plain(v.rows.map(r => r.cells.tag.text)), ['v-2', 'V-10']);
  assert.deepEqual([row(v, 'gv').cells.nc.text, row(v, 'gv2').cells.nc.text], ['Yes', 'No']);
  const e = L.table(setup(), 'equipment');
  assert.deepEqual([e.rows.length, row(e, 'pu').cells.tag.dup, row(e, 'pu').cells.service.text], [2, true, 'FEED']);
  assert.equal(L.table(setup(), 'instruments').rows[0].cells.loc.text, 'Field mounted');
  assert.equal(row(v, 'gv').cells.tag.dup, undefined);
});

test('an edit reaches every piece; the same text changes nothing', () => {
  const r = run('lines', [['line:L-1', 'size', '65'], ['line:L-1', 'designP', '10'], ['line:L-2', 'size', '25'], ['line:L-1', '_sheet', 'x'], ['no such row', 'size', '1'], ['u1', 'nope', '1']]);
  assert.deepEqual(r.patches, ['a1', 'a2', 'b1'].map((id, i) => ({ sheetId: i < 2 ? 's1' : 's2', id, patch: { props: { size: '65' } } })));
  assert.deepEqual([r.cells, r.errors, r.notes], [1, [], []]);
  assert.deepEqual(run('lines', [['line:L-1', 'spec', 'A1']]).patches.map(p => p.id), ['a2', 'b1']); // only what differs
  assert.deepEqual(run('lines', [['line:L-1', 'spec', 'A1 | B1']]).patches, []); // the mixed text itself, pasted back
});

test('values are checked; one bad cell does not stop the others', () => {
  const r = run('lines', [['u1', 'designP', '150 psig'], ['u1', 'opT', 'hot'], ['u1', 'tracing', 'steam'], ['u2', 'tracing', 'Coal'], ['u2', 'lineType', ''], ['line:L-2', 'size', '40'], ['u2', 'testP', '1,5'], ['line:L-1', 'designP', '']]);
  assert.deepEqual(r.patches.map(p => [p.id, p.patch.props]), [['u1', { designP: 10.342, tracing: 'ST' }], ['u2', { testP: 1.5 }], ['a1', { designP: null }]]);
  assert.deepEqual(r.errors.map(e => `${e.row} ${e.key}`), ['u1 opT', 'u2 tracing', 'u2 lineType', 'line:L-2 size']);
  assert.match(r.errors[3].error, /locked/);
  const us = run('lines', [['u1', 'designP', '100'], ['u1', 'designT', '212'], ['u2', 'designP', '7 barg'], ['line:L-1', 'designP', '145.038']], 'US');
  assert.deepEqual(us.patches.map(p => p.patch.props), [{ designP: 6.895, designT: 100 }, { designP: 7 }]); // 145.038 psig is the shown text
  assert.deepEqual(run('valves', [['gv', 'nc', 'no'], ['gv2', 'nc', 'x'], ['gv', 'desc', 'a\r\nb']]).patches.map(p => p.patch), [{ props: { nc: false }, desc: 'a\nb' }, { props: { nc: true } }]);
  assert.equal(run('valves', [['gv', 'nc', 'maybe']]).errors.length, 1);
  assert.deepEqual([run('instruments', [['fic', 'tag', '']]).errors.length, run('instruments', [['fic', 'tag', 'TIC-7']]).errors.length], [1, 0]);
});

test('joining two lines is allowed and said', () => {
  assert.match(run('lines', [['u1', 'lineNo', 'l-2']]).notes[0], /exists already/);
  assert.deepEqual([run('lines', [['line:L-1', 'lineNo', 'L-3']]).notes, run('lines', [['line:L-1', 'lineNo', 'l-1']]).notes], [[], []]);
});

test('sorting and filtering', () => {
  const t = L.table(setup(), 'lines');
  assert.deepEqual(plain(L.sort(t.rows, 'size', 1).map(r => r.cells.size.text)), ['25', '50 | 80', '', '']);
  assert.deepEqual(plain(L.sort(t.rows, 'size', -1).map(r => r.cells.size.text)), ['50 | 80', '25', '', '']);
  assert.deepEqual(plain(L.filter(t.rows, ' two 25').map(r => r.id)), ['line:L-2']);
  assert.equal(L.filter(t.rows, ' ').length, 4);
});

test('the clipboard text goes to a spreadsheet and back', () => {
  const m = [['a', '4"', 'x\ty'], ['two\nlines', '', '=SUM(1)'], ['-5', '-x', '"q"']];
  assert.deepEqual(plain(L.fromTSV(L.toTSV(m))), m);
  assert.match(L.toTSV([['=1+1', '@x', '-5']]), /^'=1\+1\t'@x\t-5$/);
  assert.deepEqual(plain(L.fromTSV('a\tb\r\nc\td\r\n')), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(plain(L.fromTSV('a\n\nb')), [['a'], [''], ['b']]);
  assert.deepEqual(plain(L.fromTSV('"open\tb')), [['"open', 'b']]);
  assert.deepEqual(plain(L.fromTSV('\t')), [['', '']]);
});

test('where pasted cells go', () => {
  const sel = (r0, c0, r1, c1) => ({ r0, c0, r1, c1 }), at = p => p.cells.map(c => `${c.r}${c.c}${c.text}`).join(' ');
  assert.equal(at(L.place([['x']], sel(1, 1, 2, 2), 9, 9)), '11x 12x 21x 22x');
  assert.equal(at(L.place([['x'], ['y']], sel(0, 0, 3, 0), 9, 9)), '00x 10y 20x 30y');
  assert.equal(at(L.place([['x', 'y'], ['z']], sel(0, 0, 0, 0), 9, 9)), '00x 01y 10z'); // short rows leave cells alone
  const cut = L.place([['x', 'y'], ['z', 'w']], sel(1, 1, 1, 1), 2, 2);
  assert.deepEqual([at(cut), cut.cut], ['11x', 3]);
});
