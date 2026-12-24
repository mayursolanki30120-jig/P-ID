// PID.ExcelLib: export of the edit table and what a changed workbook means (ROADMAP G1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION, 'js/procdata-lib.js', 'js/specs-lib.js', 'js/linedata-lib.js', 'js/grid-lib.js', 'js/excel-lib.js');
const L = PID.ExcelLib;
const plain = v => JSON.parse(JSON.stringify(v));
const pipe = (id, lineNo, props, o) => Object.assign({ id, type: 'pipe', lineType: 'process', lineNo, props }, o);
const items = () => [pipe('a1', 'L-1', { size: '50', designP: 10, fluid: 'WATER' }), pipe('a2', 'L-1', { size: '50' }), pipe('b1', 'L-2', { size: '1/2', insThk: 33.333 }), pipe('c1', 'L-3', { size: '25' }, { locked: true }),
  { id: 'gv', type: 'component', symbol: 'valve.gate', tag: 'HV-1', desc: 'a\nb', props: { nc: true } }, { id: 'cv', type: 'component', symbol: 'valve.control', tag: 'FV-1', desc: '', props: { fail: 'FC' } }];
const ctx = (list = items(), units = 'SI') => ({ sheets: [{ id: 's', name: 'One', items: list }], symbolDef: it => PID.Symbols.get(it.symbol), locked: it => !!it.locked, units });

/** The exported workbook as the reader gives it back. */
function exported(c = ctx()) {
  const v = x => (x === null || x.v === '' || x.v === undefined ? null : { t: typeof x.v === 'number' ? 'n' : 's', v: x.v });
  return L.spec(c, { title: 'T', projectId: 'p1', at: 'now' }).sheets.map(s => ({ name: s.name, rows: s.rows.map(r => (r.cells || r).map(v)) }));
}
/** Set cells: [sheet name, key, heading, value]. */
function edit(sheets, list) {
  for (const [name, key, head, value] of list) {
    const s = sheets.find(x => x.name === name), c = s.rows[0].findIndex(h => h && h.v === head), r = s.rows.find(x => x[0] && x[0].v === key);
    assert.ok(c > 0 && r, `${key} ${head}`);
    r[c] = value === null ? null : typeof value === 'object' ? value : { t: typeof value === 'number' ? 'n' : 's', v: value };
  }
  return sheets;
}
const brief = r => plain(r.changes.map(c => [c.item, c.field, c.now, c.next, c.conflict, c.error].map(x => (x === false || x === '' ? '-' : String(x))).join(' / ')));

test('an unchanged workbook has no changes, whatever the units', () => {
  for (const u of ['SI', 'US']) { const r = L.changes(ctx(items(), u), exported(ctx(items(), u))); assert.deepEqual([r.ok, r.changes.length, plain(r.problems), r.meta.projectId], [true, 0, [], 'p1']); }
  const r = L.changes(ctx(items(), 'US'), edit(exported(), [['Lines', 'line:L-1', 'Design P (barg)', 12]])); // written in bar, project in psi now
  assert.deepEqual(plain(L.patches(ctx(items(), 'US'), r, r.changes).patches), [{ sheetId: 's', id: 'a1', patch: { props: { designP: 12 } } }, { sheetId: 's', id: 'a2', patch: { props: { designP: 12 } } }]);
});

test('texts stay texts, numbers are numbers, the original is hidden', () => {
  const s = L.spec(ctx(), {}), lines = s.sheets[0], cell = head => lines.rows.find(r => (r.cells || r)[0].v === 'line:L-2')[lines.rows[0].cells.findIndex(h => h.v === head)];
  assert.deepEqual([cell('Size').s, cell('Size').t, cell('Insul. thk. (mm)').v], ['text', 's', 33.333]);
  const size = lines.rows[0].cells.findIndex(h => h.v === 'Size'), l1 = lines.rows.slice(1).find(r => r[0].v === 'line:L-1')[size];
  assert.deepEqual(plain(l1), { v: '50', s: 'text', t: 's' }); // looks like a number, is a text
  assert.deepEqual(plain(s.sheets.map(x => [x.name, !!x.hidden])), [['Lines', false], ['Valves and fittings', false], ['_original', true]]);
  assert.ok(lines.validations.some(v => v.list.includes('Steam')));
});

test('changes, clearing, checkboxes, and values that cannot be used', () => {
  const r = L.changes(ctx(), edit(exported(), [['Lines', 'line:L-1', 'Size', 80], ['Lines', 'line:L-1', 'Fluid', null], ['Lines', 'line:L-2', 'Oper. T (°C)', 'hot'], ['Lines', 'line:L-2', 'Heat tracing', 'steam'], ['Lines', 'line:L-3', 'Size', '40'],
    ['Lines', 'line:L-2', 'Fluid', { t: 'e', v: '#REF!' }], ['Valves and fittings', 'gv', 'Normally closed', { t: 'b', v: false }], ['Valves and fittings', 'gv', 'Fail position', 'FO'], ['Valves and fittings', 'gv', 'Type', 'Ball']]));
  assert.deepEqual(brief(r), ['L-1 / Size / 50 / 80 / - / -', 'L-1 / Fluid / WATER / - / - / -', 'L-2 / Fluid / - / #REF! / - / The cell holds an Excel error (#REF!)', 'L-2 / Operating temperature / - / hot / - / “hot” is not a number in °C',
    'L-2 / Heat tracing / - / steam / - / -', 'L-3 / Size / 25 / 40 / - / The item or its layer is locked', 'HV-1 / Normally closed / Yes / No / - / -', 'HV-1 / Fail position / - / FO / - / This item has no such field']);
  const p = L.patches(ctx(), r, r.changes);
  assert.equal(p.cells, 4);
  assert.deepEqual(plain(p.patches), [{ sheetId: 's', id: 'a1', patch: { props: { size: '80', fluid: '' } } }, { sheetId: 's', id: 'a2', patch: { props: { size: '80' } } }, { sheetId: 's', id: 'b1', patch: { props: { tracing: 'ST' } } }, { sheetId: 's', id: 'gv', patch: { props: { nc: false } } }]);
  assert.equal(L.patches(ctx(), r, []).patches.length, 0);
});

test('the drawing changed after the export', () => {
  const now = items();
  now[0].props.fluid = 'STEAM'; // both changed: a conflict
  now[2].props.size = '65'; // only the drawing changed: nothing to do
  now[0].lineNo = now[1].lineNo = 'L-9'; // renumbered: still the same line
  now.splice(5, 1); // deleted
  const r = L.changes(ctx(now), edit(exported(), [['Lines', 'line:L-1', 'Fluid', 'ACID'], ['Lines', 'line:L-1', 'Spec', 'B1']]));
  assert.deepEqual(brief(r), ['L-9 / Spec / - / B1 / - / -', 'L-9 / Fluid / STEAM / ACID / true / -']);
  assert.match(plain(r.problems).join(), /1 item is no longer on the drawing/);
  // without the hidden sheet everything is compared with the drawing
  const two = L.changes(ctx(now), exported().filter(s => s.name !== '_original'));
  assert.equal(two.meta, null);
  assert.deepEqual(brief(two), ['L-2 / Size / 65 / 1/2 / - / -']);
});

test('sorted, moved, deleted and added rows and columns', () => {
  const s = edit(exported(), [['Lines', 'line:L-2', 'Size', '65']]), lines = s[0];
  const twice = lines.rows[1].slice();
  twice[3] = { t: 's', v: '999' };
  lines.rows = [lines.rows[0], ...lines.rows.slice(1).reverse(), twice, [null, { t: 's', v: 'L-NEW' }], [null, null], []];
  lines.rows = lines.rows.map(r => { const c = r.slice(); const k = c.shift(); c.splice(4, 0, k); c.splice(1, 1); return c; }); // key further right, line type deleted
  lines.rows[0].push({ t: 's', v: 'My notes' });
  s.push({ name: 'Mine', rows: [[{ t: 's', v: 'x' }]] }, { name: 'Copy', rows: lines.rows });
  const r = L.changes(ctx(), s);
  assert.deepEqual(brief(r), ['L-2 / Size / 1/2 / 65 / - / -']);
  const p = plain(r.problems).join('\n');
  for (const t of [/“My notes” not read/, /1 row without a key/, /1 row has a key that is there already/, /“Mine” was not read/, /“Copy” was not read: there are two/]) assert.match(p, t);
  for (const other of [[], [{ name: 'a', rows: [] }], [{ name: 'a', rows: [[{ t: 's', v: 'Line no.' }]] }]]) assert.equal(L.changes(ctx(), other).ok, false);
});
