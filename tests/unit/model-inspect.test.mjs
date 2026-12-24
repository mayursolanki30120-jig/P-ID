// PID.Model.inspect: a damaged stored drawing is recognised before migrate() makes the best of it (ROADMAP K8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION);
const M = PID.Model;
const plain = v => JSON.parse(JSON.stringify(v));
const pump = (x, o) => Object.assign({ id: 'c' + x, type: 'component', symbol: 'pump.centrifugal', x, y: 100 }, o);
const pipe = points => ({ id: 'p1', type: 'pipe', lineType: 'process', points });
const drawing = (items, o) => Object.assign(plain(new PID.Doc(null, { silent: true }).toJSON()), { items }, o);
const look = (json, count) => { const r = M.inspect(json, count); return [r.ok, r.broken, r.items, r.lost, r.problems.join('; ')]; };

test('a drawing as the app stores it has no problems, on one sheet or on several', () => {
  const doc = new PID.Doc(drawing([pump(100), pump(300), pipe([[120, 100], [280, 100]]), { id: 't', type: 'text', x: 0, y: 0, text: 'A' }]), { silent: true });
  assert.deepEqual(look(doc.toJSON(), 4), [true, false, 4, 0, '']);
  assert.deepEqual(look(JSON.stringify(doc.toJSON())), [true, false, 4, 0, '']);
  assert.deepEqual(look(M.defaultDoc(), 0), [true, false, 0, 0, '']);
  const two = drawing([pump(100)], { sheets: { v: 1, active: 'a', list: [{ id: 'a', name: 'One', sheet: null, items: null }, { id: 'b', name: 'Two', sheet: {}, items: [pump(1), pump(2)] }] } });
  assert.deepEqual(look(two, 1), [true, false, 3, 0, '']);
});

test('missing parts are named', () => {
  for (const bad of [undefined, null, '', '{"items":[', 42, []]) assert.deepEqual(look(bad, 7), [false, true, 0, 7, 'there is no drawing in it']);
  const d = drawing([pump(100)]);
  assert.deepEqual(look(Object.assign({}, d, { items: undefined }), 3), [false, true, 0, 3, 'the items of the sheet are missing; 3 of 3 items cannot be read']);
  assert.deepEqual(look(Object.assign({}, d, { sheet: null })), [false, true, 1, 0, 'the format and title block of the sheet are missing']);
  assert.deepEqual(look({ schema: 1 }), [false, true, 0, 0, 'the contents of the sheet are missing']);
  assert.deepEqual(look(Object.assign({}, d, { sheets: 'x' })), [false, true, 1, 0, 'its list of sheets is missing']);
  const list = [{ id: 'a', name: 'One', sheet: null, items: null }, { id: 'b', name: 'Two', sheet: {}, items: null }, null];
  assert.deepEqual(look(Object.assign({}, d, { sheets: { active: 'a', list } })), [false, true, 1, 0, 'sheet 3 is missing; the items of sheet "Two" are missing']);
});

test('opening a damaged drawing gives one without damage, so that it is recovered once', () => {
  const d = drawing([pump(100), null]), list = [{ id: 'a', name: 'One', sheet: null, items: null }, { id: 'b', name: 'Two', sheet: null, items: [null, pump(1), { type: 'x' }, pipe([[1, 2]])] }, null, { id: 'c', name: 'Three' }];
  for (const bad of [d, Object.assign({}, d, { sheet: null }), Object.assign({}, d, { sheets: 'x' }), Object.assign({}, d, { sheets: { active: 'a', list } }), Object.assign({}, d, { sheets: { active: 'gone', list: list.slice(1) } }), { schema: 1 }, null]) {
    assert.equal(M.inspect(bad).ok, false);
    assert.deepEqual(look(M.migrate(bad)).slice(0, 2), [true, false], JSON.stringify(bad));
  }
  assert.equal(M.migrate(Object.assign({}, d, { sheets: { active: 'a', list } })).sheets.list[1].items.length, 1);
});

test('the items that opening the drawing leaves out are counted, no others', () => {
  const kept = json => M.migrate(json).items.length;
  for (const it of [null, 5, [], { type: 'valve' }, pipe([[1, 2]]), pipe([[1, 2], null]), pipe('x')]) {
    const d = drawing([pump(100), it]);
    assert.deepEqual(look(d), [false, false, 1, 1, '1 of 2 items cannot be read'], JSON.stringify(it));
    assert.equal(kept(d), 1, JSON.stringify(it));
  }
  // a missing number, an unknown symbol and older notations can be put right
  const fine = drawing([pump(100), pump('200'), pump(NaN), pump(400, { symbol: '' }), pipe([{ x: 0, y: 1 }, { x: 5, y: 1 }]), Object.assign(pipe([[1, 2], [3, NaN], 7]), { id: 'p2' })]);
  assert.deepEqual(look(fine), [true, false, 6, 0, '']);
  assert.equal(kept(fine), 6);
  assert.deepEqual(look(drawing([pump(100)]), 5), [false, false, 1, 4, '4 of 5 items cannot be read'], 'fewer items than were stored');
});
