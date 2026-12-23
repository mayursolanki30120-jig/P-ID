// PID.Model.migrate: old, damaged and newer documents open safely (ROADMAP K7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPID, FOUNDATION, ROOT } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION);
const M = PID.Model;
// objects made inside the VM have that realm's prototypes; compare plain JSON copies
const plain = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const fixture = name => JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8'));

test('every schema below the current one has an upgrade step', () => {
  assert.ok(M.SCHEMA >= 1);
  for (let v = 1; v < M.SCHEMA; v++) assert.equal(typeof M.MIGRATIONS[v], 'function', `missing MIGRATIONS[${v}]`);
});

test('schemaOf: missing or bad values count as schema 1', () => {
  assert.equal(M.schemaOf({}), 1);
  assert.equal(M.schemaOf({ schema: '1' }), 1);
  assert.equal(M.schemaOf({ schema: 0 }), 1);
  assert.equal(M.schemaOf({ schema: 7 }), 7);
  assert.equal(M.schemaOf(null), 1);
});

test('legacy schema-1 drawing opens complete and repaired', () => {
  const out = M.migrate(fixture('schema1-legacy.json'));
  assert.equal(out.schema, M.SCHEMA);
  assert.equal(out.sheet.titleBlock.project, 'Legacy test');
  assert.equal(out.sheet.titleBlock.title, 'PIPING & INSTRUMENT DIAGRAM', 'missing title-block fields get defaults');
  assert.deepEqual(plain(out.sheet.notes), ['NOTE ONE', 'NOTE TWO'], 'notes text becomes a list');
  assert.equal(out.settings.gridSize, 10);
  assert.equal(out.settings.lineJumps, 'none', 'lineJumps:false becomes "none"');
  const ids = out.items.map(i => i.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.equal(out.items.length, 6, 'the 1-point pipe and the unknown item are dropped');
  const pump = out.items.find(i => i.tag === 'P-101');
  assert.equal(pump.x, 400, 'numeric strings become numbers');
  const lic = out.items.find(i => i.props && i.props.fn === 'LIC');
  assert.equal(lic.tag, 'LIC-101', 'instrument tag derived from function + loop');
  const p2 = out.items.find(i => i.id === 'p2');
  assert.deepEqual(plain(p2.points), [[0, 0], [10, 0]], 'object points become [x, y]');
  assert.equal(p2.to, null, 'connection to a missing item is dropped');
  assert.equal(out.items.find(i => i.id === 'p1').to.item, 'c2', 'valid connection kept');
  assert.equal(out.meta.newerSchema, undefined);
});

test('migrate is idempotent', () => {
  const once = M.migrate(fixture('schema1-legacy.json'));
  const twice = M.migrate(once);
  assert.deepEqual(plain(twice.items), plain(once.items));
  assert.deepEqual(plain(twice.sheet), plain(once.sheet));
  assert.deepEqual(plain(twice.settings), plain(once.settings));
});

test('garbage in gives an empty, valid drawing', () => {
  for (const bad of [null, undefined, 42, 'not json', '[]', {}, { items: 'x' }]) {
    const out = M.migrate(bad);
    assert.equal(out.schema, M.SCHEMA);
    assert.deepEqual(plain(out.items), []);
    assert.ok(out.sheet.width > 0 && out.sheet.height > 0);
  }
});

test('a wrapped record {doc: {...}} is unwrapped', () => {
  const out = M.migrate({ name: 'v1', doc: fixture('schema1-legacy.json') });
  assert.equal(out.sheet.titleBlock.drawingNo, 'PID-900');
});

test('a drawing from a newer app version opens, keeps unknown data and is marked newer', () => {
  const src = Object.assign(fixture('schema1-legacy.json'), { schema: M.SCHEMA + 1, futureFeature: { a: 1 } });
  const out = M.migrate(src);
  assert.equal(out.meta.newerSchema, M.SCHEMA + 1);
  assert.deepEqual(plain(out.futureFeature), { a: 1 }, 'unknown top-level keys survive');
  assert.ok(out.items.length > 0);
  // saving it again under this version clears the marker only when it really is current
  assert.equal(M.migrate(Object.assign(out, { schema: M.SCHEMA })).meta.newerSchema, undefined);
});

test('multi-sheet structure: a damaged list is repaired, a missing one stays absent', () => {
  const base = fixture('schema1-legacy.json');
  assert.equal(M.migrate(base).sheets, undefined);
  const out = M.migrate(Object.assign({}, base, { sheets: { active: 'nope', list: [{ id: 'a' }, { id: 'a', name: '' }, 7] } }));
  assert.equal(out.sheets.list.length, 2);
  assert.notEqual(out.sheets.list[0].id, out.sheets.list[1].id, 'duplicate sheet ids are renamed');
  const active = out.sheets.list.find(e => e.id === out.sheets.active);
  assert.equal(active.items, null, 'the active sheet lives in data.items');
  assert.ok(out.sheets.list.filter(e => e !== active).every(e => Array.isArray(e.items) && e.sheet));
  assert.equal(M.migrate(Object.assign({}, base, { sheets: 'broken' })).sheets, undefined);
});

test('a try that is taken back inside a step leaves the rest of the step to commit', () => {
  const d = new PID.Doc(PID.Model.defaultDoc(), { silent: true });
  d.commit('start');
  const a = d.add(PID.Model.text(10, 10, 'A')), back = d.mark();
  d.add(PID.Model.text(20, 20, 'B'));
  back();
  assert.deepEqual([d.items.length, d.fresh.has(a.id), d.commit('step')], [1, true, true]);
  // nothing before the try: nothing to commit
  const start = d.mark();
  d.update(a.id, { x: 50 });
  start();
  assert.deepEqual([d.get(a.id).x, d.dirty, d.fresh.size, d.commit('nothing')], [10, false, 0, false]);
});
