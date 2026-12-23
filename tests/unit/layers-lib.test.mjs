// Layer rules (js/layers-lib.js, ROADMAP B4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION);
const LL = PID.LayerLib;
const plain = v => JSON.parse(JSON.stringify(v));

/** A pump, a valve on a utility line, a valve between process and utility, an instrument and a text. */
function drawing(layers) {
  const d = new PID.Doc(PID.Model.defaultDoc(), { silent: true });
  const M = PID.Model;
  const add = it => d.add(it).id;
  const ids = {
    pump: add(M.component('pump.centrifugal', 100, 100)), v1: add(M.component('valve.gate', 300, 100)), v2: add(M.component('valve.gate', 500, 100)),
    inst: add(M.component('inst.field', 300, 300)), text: add(M.text(10, 10, 'NOTE')),
  };
  const line = (type, a, b) => add(M.pipe([[a, 100], [b, 100]], type, {}));
  Object.assign(ids, { u: line('utility', 320, 480), p: line('process', 520, 700), s: line('electric', 0, 50) });
  d.update(ids.u, { from: { item: ids.v1, port: 'out' }, to: { item: ids.v2, port: 'in' } });
  d.update(ids.p, { from: { item: ids.v2, port: 'out' } });
  if (layers) d.setSettings({ layers });
  d.commit('drawing');
  return { d, ids, at: k => LL.layerOf(d.get(ids[k]), d) };
}

test('every item has a discipline layer', () => {
  const { at, d } = drawing();
  assert.deepEqual(['pump', 'v1', 'v2', 'inst', 'text', 'u', 'p', 's'].map(at),
    ['process', 'utility', 'process', 'instrument', 'annotation', 'utility', 'process', 'instrument']);
  const m = LL.assignments(d);
  for (const it of d.items) assert.equal(m.get(it.id), LL.layerOf(it, d)); // indexed and direct lookups agree
  assert.equal(LL.states(d), null);
});

test('an in-line flow element stays with its line, a bubble does not', () => {
  const { d } = drawing();
  const sym = PID.Symbols.all ? PID.Symbols.all().find(s => s.category === 'Primary Elements' && s.inline) : null;
  assert.ok(sym, 'an in-line primary element exists');
  const fe = d.add(PID.Model.component(sym.id, 800, 100)).id;
  assert.equal(LL.layerOf(d.get(fe), d), 'instrument'); // not connected yet
  d.add(PID.Model.pipe([[700, 100], [780, 100]], 'process', { to: { item: fe, port: sym.ports[0].id } }));
  d.add(PID.Model.pipe([[820, 100], [900, 100]], 'process', { from: { item: fe, port: sym.ports[1].id } }));
  assert.equal(LL.layerOf(d.get(fe), d), 'process');
});

test('an item on a user layer returns to its discipline layer when the layer is deleted', () => {
  const { d, ids, at } = drawing({ list: [{ id: 'a', name: 'Phase 2', visible: false }] });
  d.update(ids.pump, { layer: 'a' });
  assert.equal(at('pump'), 'a');
  assert.equal(LL.isHidden(d.get(ids.pump), d), true);
  assert.equal(LL.isHidden(d.get(ids.v2), d), false);
  d.setSettings({ layers: LL.remove(LL.rules(d), 'a') });
  assert.equal(at('pump'), 'process');
  assert.equal(LL.isHidden(d.get(ids.pump), d), false);
  d.update(ids.pump, { layer: 'revision' }); // not a layer for items
  assert.equal(at('pump'), 'process');
  d.update(ids.pump, { layer: null });
  assert.equal('layer' in d.get(ids.pump), false);
});

test('a layer lock counts like the item lock', () => {
  const { d, ids } = drawing({ auto: { utility: { locked: true } } });
  assert.equal(PID.isLocked(d.get(ids.v1), d), true);
  assert.equal(PID.isLocked(d.get(ids.pump), d), false);
  d.update(ids.pump, { locked: true });
  assert.equal(PID.isLocked(d.get(ids.pump), d), true);
  assert.equal(PID.isLocked(null, d), false);
});

test('a layer lock holds a new item only after the command that draws it', () => {
  const { d, ids } = drawing({ auto: { process: { locked: true } } });
  const locked = id => PID.isLocked(d.get(id), d);
  const id = d.add(PID.Model.pipe([[0, 500], [90, 500]], 'process', {})).id;
  d.update(id, { points: [[0, 500], [120, 500]] });
  assert.deepEqual([locked(id), locked(ids.pump)], [false, true]); // what was there is protected all the time
  assert.equal(LL.isHidden(d.get(id), d), false);
  d.update(id, { locked: true });
  assert.equal(locked(id), true); // its own lock counts at once
  d.update(id, { locked: false });
  d.commit('line');
  assert.equal(locked(id), true);
  const next = d.add(PID.Model.pipe([[0, 600], [90, 600]], 'process', {})).id;
  d.load(plain(d.toJSON()));
  assert.equal(locked(next), true); // opened, undone or redone: not new any more
});

test('a symbol of another category moves its items to another discipline layer at once', () => {
  const { d } = drawing({ auto: { instrument: { visible: false } } });
  const def = category => ({ id: 'custom.probe', name: 'Probe', custom: true, category, ports: [], bbox: { x: -10, y: -10, w: 20, h: 20 }, body: '' });
  PID.Symbols.registerCustom(def('Pumps'));
  const id = d.add(PID.Model.component('custom.probe', 700, 700)).id, rev = d.rev;
  assert.equal(LL.isHidden(d.get(id), d), false);
  PID.Symbols.registerCustom(def('Instruments'));
  assert.deepEqual([LL.isHidden(d.get(id), d), d.rev], [true, rev]);
  PID.Symbols.removeCustom('custom.probe');
});

test('rules are cleaned: bad values, duplicate ids and names', () => {
  const r = LL.normalize({ auto: { process: { visible: 'x', color: 'red' }, foo: {} }, list: [null, { id: 'process' }, { id: 'a', name: ' A ', color: '#FF0000' }, { id: 'a' }, { id: 'b', name: 'a' }, { id: 'c' }] });
  assert.deepEqual(plain(r.list.map(l => [l.id, l.name, l.color])), [['a', 'A', '#ff0000'], ['b', 'a 2', null], ['c', 'Layer', null]]);
  assert.deepEqual(plain(r.auto.process), { visible: true, locked: false, print: true, color: null });
  assert.equal('foo' in r.auto, false);
  for (const bad of [null, 5, 'x', [], {}]) assert.equal(LL.normalize(bad).list.length, 0);
  const before = JSON.stringify(r);
  LL.patch(r, 'a', { visible: false }); LL.add(r, 'z', 'Z'); LL.remove(r, 'a');
  assert.equal(JSON.stringify(r), before); // inputs are not changed
});

test('odd colours and layer ids do no harm', () => {
  const r = LL.normalize({ auto: { process: { color: ['#ff0000'] } }, list: [{ id: 'a', name: 'A', color: { toString: () => '#ff0000' } }] });
  assert.equal(r.auto.process.color, null);
  assert.equal(r.list[0].color, null);
  const { d, ids, at } = drawing({ auto: { process: { locked: true } } });
  d.update(ids.pump, { layer: 'constructor' }); // not a layer, whatever Object.prototype says
  assert.equal(at('pump'), 'process');
  assert.equal(LL.isHidden(d.get(ids.pump), d), false);
  assert.equal(PID.isLocked(d.get(ids.pump), d), true);
});

test('names: a taken one is numbered, the renamed layer gives way, automatic names are reserved', () => {
  let r = LL.add(LL.add(LL.add(LL.normalize(null), 'a'), 'b'), 'c', 'Process');
  const names = () => plain(r.list.map(l => l.name));
  assert.deepEqual(names(), ['Layer 1', 'Layer 2', 'Process 2']);
  r = LL.patch(r, 'a', { name: ' layer  2 ' });
  assert.deepEqual(names(), ['layer 2 2', 'Layer 2', 'Process 2']);
  r = LL.patch(r, 'a', { name: '   ' }); // blank: the old name stays
  r = LL.patch(r, 'b', { name: 'Layer 2' }); // its own name is not taken
  assert.deepEqual(names(), ['layer 2 2', 'Layer 2', 'Process 2']);
  const long = 'x'.repeat(80);
  r = LL.patch(LL.patch(r, 'a', { name: long }), 'b', { name: long });
  assert.deepEqual(plain(r.list.slice(0, 2).map(l => l.name)), ['x'.repeat(60), 'x'.repeat(58) + ' 2']);
  assert.deepEqual(plain(LL.normalize(plain(r)).list), plain(r.list)); // stable when it is loaded again
});

test('states: indexed per change, and for a plain JSON drawing too', () => {
  const { d, ids } = drawing({ auto: { utility: { visible: false } } });
  const s = LL.states(d);
  assert.equal(LL.states(d), s); // nothing changed: the same map
  assert.deepEqual(['v1', 'v2', 'u'].map(k => LL.isHidden(d.get(ids[k]), d)), [true, false, true]);
  d.update(ids.u, { lineType: 'process' }); // takes its valve along to another layer
  assert.notEqual(LL.states(d), s);
  assert.deepEqual(['v1', 'v2', 'u'].map(k => LL.isHidden(d.get(ids[k]), d)), [false, false, false]);
  assert.equal(LL.isHidden(Object.assign({}, d.get(ids.u), { lineType: 'utility' }), d), true); // a changed copy is judged by itself
  const json = plain(d.toJSON());
  assert.deepEqual(plain([...LL.assignments(json)]), plain([...LL.assignments(d)]));
  assert.equal(LL.states(json).get(ids.pump).visible, true);
});

test('names for "Automatic (…)" and the bounds of what is shown or printed', () => {
  const { d, ids } = drawing({ auto: { annotation: { print: false }, instrument: { visible: false } } });
  const items = keys => keys.map(k => d.get(ids[k]));
  assert.deepEqual(plain(LL.autoNames(d, items(['pump', 'v2']))), ['Process']);
  assert.deepEqual(plain(LL.autoNames(d, items(['text', 'u', 'pump']))), ['Process', 'Utility', 'Annotation']);
  d.update(ids.text, { x: -500 });
  d.update(ids.inst, { y: 900 });
  const all = d.bounds(), seen = LL.visibleBounds(d), paper = LL.printedBounds(d);
  assert.ok(all.x < -400 && all.y + all.h > 850);
  assert.ok(seen.x < -400 && seen.y + seen.h < 850); // the hidden instrument does not count
  assert.ok(paper.x > -100 && paper.y + paper.h < 850); // nor does the text that is not printed
  d.setSettings({ layers: LL.normalize(null) });
  assert.deepEqual(plain(LL.printedBounds(d)), plain(all));
});

test('new items go on the active layer only while it takes new items', () => {
  const { d } = drawing({ list: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', locked: true }] });
  const on = id => { LL.active = id; return LL.onActive({}, d).layer; };
  assert.deepEqual([on('a'), on('b'), on('gone'), on('constructor'), on(null)], ['a', undefined, undefined, undefined, undefined]);
});

test('DXF names are valid, short and unique', () => {
  const long = 'A very long layer name that does not fit';
  const names = [...LL.dxfNames(LL.normalize({ list: [{ id: '1', name: 'Phase 2 / Büro' }, { id: '2', name: long }, { id: '3', name: long + '!' }, { id: '4', name: '配管' }, { id: '5', name: '仪表' }] })).values()];
  assert.equal(names[0], 'PID-U-PHASE-2-BURO');
  assert.equal(new Set(names).size, names.length);
  for (const n of names) assert.match(n, /^[A-Z0-9$_-]{1,31}$/);
});

test('a layer survives save and load, and default items carry no layer key', () => {
  const { d, ids } = drawing({ list: [{ id: 'a', name: 'A', print: false }] });
  d.update(ids.text, { layer: 'a' });
  const back = new PID.Doc(plain(d.toJSON()), { silent: true });
  assert.equal(back.get(ids.text).layer, 'a');
  assert.equal('layer' in back.get(ids.pump), false);
  assert.equal(LL.isPrinted(LL.states(back).get(ids.text)), false);
});
