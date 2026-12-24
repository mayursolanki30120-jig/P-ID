// PID.TitleBlockLib: title block templates as data (ROADMAP B2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID } from '../helpers/load.mjs';

const PID = loadPID('js/core.js', 'js/titleblock-lib.js', 'js/model.js');
const L = PID.TitleBlockLib;
const plain = v => JSON.parse(JSON.stringify(v));
const make = (rows, o) => L.normalize(Object.assign({ name: 'T', width: 100, rows: rows.map(cells => ({ h: 10, cells })) }, o));
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

/** The cells cover the block exactly: no gap, no overlap. */
function tiles(t) {
  const g = L.grid(t);
  assert.ok(Math.abs(g.cells.reduce((a, c) => a + c.w * c.h, 0) - g.w * g.h) < 1e-6, 'area');
  for (const a of g.cells) {
    assert.ok(a.x > -1e-6 && a.y > -1e-6 && a.x + a.w < g.w + 1e-6 && a.y + a.h < g.h + 1e-6 && a.w > 0, 'inside');
    for (const b of g.cells) if (a !== b) assert.ok(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) < 1e-6 || Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) < 1e-6, 'overlap');
  }
  return g;
}

test('the starters are clean and their cells fill the block', () => {
  for (const t of L.STARTERS) { assert.deepEqual(plain(L.normalize(t)), plain(t)); tiles(t); }
  assert.equal(L.STARTERS[0].width, 180);
});

test('cells that span rows never overlap, whatever is asked for', () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let i = 0; i < 400; i++) tiles(make(Array.from({ length: 1 + rnd(6) }, () => Array.from({ length: 1 + rnd(4) }, () => ({ w: 1 + rnd(9), span: 1 + rnd(5) })))));
  const g = tiles(make([[{ w: 1, span: 2 }, { w: 3 }], [{ w: 1 }]]));
  assert.deepEqual(plain(g.cells.map(c => [c.x, c.y, c.w, c.h])), [[0, 0, 25, 20], [25, 0, 75, 10], [25, 10, 75, 10]]);
});

test('what does not belong in a template is taken out', () => {
  for (const bad of [null, 5, 'x', {}, { rows: [] }, { rows: [{ cells: [] }] }, []]) assert.equal(L.normalize(bad), null);
  const t = L.normalize({ width: '1e9', rows: [{ h: -4, cells: [{ w: 'x', text: { a: 1 }, image: 'https://example.com/a.png', align: 'up', onclick: 'x' }, { image: PNG }] }],
    fields: [{ key: '__proto__' }, { key: 'company' }, { key: 'constructor' }, { key: 'ok', label: 'Ok' }, { key: 'ok' }], rev: { cols: [{ key: 'constructor' }] }, border: { margins: [1, 2, 3] }, extra: 1 });
  assert.deepEqual([t.width, t.rows[0].h, t.rows[0].cells[0].text, t.rows[0].cells[0].image, t.rows[0].cells[0].align, t.rows[0].cells[1].image], [600, 3, '', '', 'left', PNG]);
  assert.deepEqual(plain(t.fields), [{ key: 'ok', label: 'Ok' }]);
  assert.deepEqual([t.border.margins, t.rev.cols.length, 'extra' in t, 'onclick' in t.rows[0].cells[0]], [null, 6, false, false]);
  for (const image of ['javascript:alert(1)', 'data:text/html;base64,AAAA', 'data:image/png;base64,AA"onload="x', PNG + 'A'.repeat(400000)]) assert.equal(make([[{ image }]]).rows[0].cells[0].image, '');
});

test('placeholders come from the title block, the sheet and the last revision', () => {
  const sheet = { size: 'A1', titleBlock: { drawingNo: 'D-1', rev: 'B', contractNo: 77, odd: {} }, revisions: [{ rev: 'A', description: 'First' }, { rev: 'B', description: 'For {company}', date: '2026-01-02' }] };
  assert.equal(L.fill('{drawingNo}-{rev} {size} {contractNo}|{revDate}|{revDescription}|{nothing}{odd}{constructor}|{ x }', sheet), 'D-1-B A1 77|2026-01-02|For {company}||{ x }');
  assert.equal(L.fill('{company}', {}), '');
  assert.deepEqual([L.keyFor('Contract no.'), L.keyFor('Contract no.', ['contractNo']), L.keyFor('Company'), L.keyFor('2nd'), L.keyFor('№')], ['contractNo', 'contractNo2', 'company2', 'field2nd', 'field']);
});

test('editing keeps the rest of the template', () => {
  const t = make([[{ w: 40, text: 'a' }, { w: 60, text: 'b' }], [{ text: 'c' }]]), texts = x => plain(x.rows.map(r => r.cells.map(c => c.text)));
  const w = x => plain(L.grid(x).cells.filter(c => c.r === 0).map(c => Math.round(c.w)));
  assert.deepEqual([texts(L.addCell(t, 0, 1)), w(L.addCell(t, 0, 1))], [[['a', 'b', ''], ['c']], [40, 30, 30]]);
  assert.deepEqual([texts(L.removeCell(t, 0, 0)), texts(L.removeCell(t, 1, 0)), texts(L.addRow(t, 0)), texts(L.moveCell(t, 0, 0, 1)), texts(L.moveRow(t, 0, 1))],
    [[['b'], ['c']], [['a', 'b']], [['a', 'b'], [''], ['c']], [['b', 'a'], ['c']], [['c'], ['a', 'b']]]);
  assert.deepEqual([w(L.moveLine(t, 0, 0, 10)), w(L.moveLine(t, 0, 0, 500)), w(L.moveLine(t, 0, 0, -500))], [[50, 50], [97, 3], [3, 97]]);
  assert.deepEqual([L.moveRowLine(t, 0, 5).rows[0].h, L.moveRowLine(t, 0, -50).rows[0].h], [15, 3]);
  const one = make([[{ text: 'only' }]]);
  assert.deepEqual(texts(L.removeCell(one, 0, 0)), [['only']]);
});

test('a drawing keeps its template; a damaged one gives the standard title block', () => {
  const d = new PID.Doc(null, { silent: true }), t = L.STARTERS[1];
  d.setSheet({ tbTemplate: plain(t) });
  assert.deepEqual(plain(PID.Model.migrate(d.toJSON()).sheet.tbTemplate), plain(t));
  for (const bad of ['x', null, { rows: 3 }]) assert.equal('tbTemplate' in PID.Model.migrate(Object.assign(plain(d.toJSON()), { sheet: { tbTemplate: bad } })).sheet, false);
  const lib = L.normalizeLibrary({ templates: [t, Object.assign({}, t, { id: 'a' }), Object.assign({}, t, { id: 'a' }), 5], default: 'a' }, (() => { let n = 0; return () => 'new' + ++n; })());
  assert.deepEqual([plain(lib.templates.map(x => x.id)), lib.default], [['new1', 'a', 'new2'], 'a']);
});
