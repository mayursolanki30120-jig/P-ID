// PID.MergeLib: two people changed the same project (ROADMAP F6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION, 'js/linedata-lib.js', 'js/merge-lines.js', 'js/merge-lib.js');
const L = PID.MergeLib, M = PID.Model;
const plain = v => JSON.parse(JSON.stringify(v));
const norm = j => plain(L.clean(new PID.Doc(plain(j), { silent: true }).toJSON()));
const comp = (id, x, y, o) => Object.assign(M.component('pump.centrifugal', x, y, { tag: id.toUpperCase() }), { id }, o);
const line = (id, points, o) => Object.assign(M.pipe(points, 'process', { lineNo: id.toUpperCase() }), { id }, o);
function start() {
  const d = M.defaultDoc();
  d.items = [comp('p1', 100, 100), comp('p2', 400, 100), line('l1', [[0, 500], [200, 500]]), M.text(5, 5, 'NOTE')];
  d.items[3].id = 't1';
  return norm(d);
}
/** Change a copy: fn(doc json, item by id). */
const edit = (j, fn) => { const c = plain(j); fn(c, id => c.items.find(i => i.id === id)); return norm(c); };
const run = (b, m, t, choose) => { const r = L.merge(b, m, t, choose); r.doc = norm(r.doc); r.conflicts = plain(r.conflicts); return r; };
const get = (r, id) => r.doc.items.find(i => i.id === id);
const brief = r => r.conflicts.map(c => `${c.item}|${c.field}|${c.mine}|${c.theirs}`);

test('changes of both sides come together, field by field', () => {
  const b = start();
  const m = edit(b, (j, g) => { g('p1').x = 150; g('l1').props.size = '80'; j.items.push(comp('new1', 9, 9)); j.sheet.notes.push('MINE'); j.sheet.titleBlock.client = 'ACME'; });
  const t = edit(b, (j, g) => { g('p1').desc = 'Feed'; g('l1').props.fluid = 'WATER'; j.items.push(comp('new2', 8, 8)); j.items = j.items.filter(i => i.id !== 't1'); j.sheet.notes.push('THEIRS'); j.sheet.titleBlock.rev = '1'; j.settings.tags = { reserved: ['P-9'] }; });
  const r = run(b, m, t);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual([get(r, 'p1').x, get(r, 'p1').desc, get(r, 'l1').props.size, get(r, 'l1').props.fluid], [150, 'Feed', '80', 'WATER']);
  assert.deepEqual(r.doc.items.map(i => i.id), ['p1', 'p2', 'l1', 'new2', 'new1']);
  assert.deepEqual([r.doc.sheet.titleBlock.client, r.doc.sheet.titleBlock.rev, r.doc.sheet.notes.slice(-2).sort().join(), r.doc.settings.tags.reserved[0]], ['ACME', '1', 'MINE,THEIRS', 'P-9']);
  assert.deepEqual([plain(r.mine), plain(r.theirs)], [{ added: 1, removed: 0, changed: 2, other: 1, total: 4 }, { added: 1, removed: 1, changed: 2, other: 2, total: 6 }]);
  // the other person gets the same drawing
  const other = run(b, t, m);
  assert.deepEqual(new Set(other.doc.items.map(i => JSON.stringify(i))), new Set(r.doc.items.map(i => JSON.stringify(i))));
  // and nothing is left to do after that
  assert.ok(L.equal(run(t, r.doc, t).doc, r.doc));
  assert.equal(run(b, b, b).theirs.total, 0);
});

test('the same field changed by both is asked, and the answer is used', () => {
  const b = start();
  const m = edit(b, (j, g) => { g('p1').x = 150; g('l1').props.size = '80'; g('p2').desc = 'same'; j.settings.gridSize = 5; });
  const t = edit(b, (j, g) => { g('p1').y = 170; g('l1').props.size = '100'; g('p2').desc = 'same'; j.settings.gridSize = 20; });
  const r = run(b, m, t);
  assert.deepEqual(brief(r), ['P1|Position|x 150, y 100|x 100, y 170', 'L1|Size|80|100']);
  assert.deepEqual([get(r, 'p1').x, get(r, 'p1').y, get(r, 'l1').props.size, r.doc.settings.gridSize], [150, 100, '80', 5]);
  const c = run(b, m, t, { [r.conflicts[0].key]: 'theirs', [r.conflicts[1].key]: 'theirs' });
  assert.deepEqual([get(c, 'p1').x, get(c, 'p1').y, get(c, 'l1').props.size], [100, 170, '100']);
});

test('nozzles of their own, headers and floors', () => {
  const port = (j, id) => { const i = j.items.find(x => x.id === id), d = new PID.Doc(plain(j), { silent: true }); return PID.Symbols.portsWorld(i, d.symbolDef(i)); };
  const b = edit(start(), (j, g) => { g('p1').nozzles = [{ id: 'n1', x: 20, y: 0, dir: 'N', size: '25NB' }, { id: 'n2', x: 40, y: 0, dir: 'N', size: '', header: { height: 20, spacing: 20, branches: [{ id: 'b1', size: '15NB' }] } }];
    const at = port(j, 'p1').find(q => q.id === 'n1'); g('l1').points = [[at.x, at.y], [at.x, 20], [600, 20]]; g('l1').from = { item: 'p1', port: 'n1' }; });
  const at = plain(port(b, 'p1').find(q => q.id === 'n1'));
  // one moves the nozzle, and the line follows; the other one leads the line another way, gives a size and adds a branch
  const m = edit(b, (j, g) => { g('p1').nozzles[0].x = 30; g('l1').points[0][0] += 10; g('l1').points[1][0] += 10; });
  const t = edit(b, (j, g) => { g('p1').nozzles[0].size = '40NB'; g('p1').nozzles[1].header.branches.push({ id: 'b2', size: '20NB' }); g('l1').points[1][1] = 10; g('l1').points[2][1] = 10; });
  for (const r of [run(b, m, t), run(b, t, m)]) {
    assert.deepEqual(brief(r), []);
    assert.deepEqual(plain(get(r, 'p1').nozzles.map(n => [n.x, n.size, n.header ? n.header.branches.map(q => q.id) : 0])), [[30, '40NB', 0], [40, '', ['b1', 'b2']]]);
    assert.deepEqual(plain(get(r, 'l1').points), [[at.x + 10, at.y], [at.x + 10, 10], [600, 10]]);
  }
  // one removes a nozzle, the other leads a line to it: it stays. One that is removed together with its line's end goes
  for (const [cut, id] of [[g => { g('p1').nozzles.shift(); }, 'n1'], [g => { delete g('p1').nozzles[1].header; }, 'b1'], [g => { delete g('p1').nozzles; }, 'b1']]) {
    const free = edit(b, (j, g) => { g('l1').from = null; }), q = port(b, 'p1').find(x => x.id === id);
    const gone = edit(free, (j, g) => cut(g)), used = edit(free, j => { j.items.push(line('l2', [[q.x, q.y], [q.x, -90]], { from: { item: 'p1', port: id } })); });
    for (const r of [run(free, gone, used), run(free, used, gone)]) { assert.deepEqual(plain([get(r, 'l2').from, get(r, 'l2').points[0]]), [{ item: 'p1', port: id }, [q.x, q.y]]); assert.ok(port(r.doc, 'p1').some(x => x.id === id)); }
  }
  assert.deepEqual(plain(get(run(b, edit(b, (j, g) => { g('p1').nozzles.shift(); }), edit(b, (j, g) => { g('p1').desc = 'x'; })), 'p1').nozzles.map(n => n.id)), ['n2']);
  // half of a place from each side would be a third place; equipment knows its floor by the place in the list
  const f = (names, x, y) => edit(b, (j, g) => { j.settings.floors = names.map((name, i) => ({ name, elev: i })); Object.assign(g('p1').nozzles[0], { x, y }); });
  assert.deepEqual(brief(run(b, f(['A', 'B', 'C'], 25, 0), f(['X', 'A'], 20, 5))).map(s => s.split('|').slice(0, 2).join()).sort(), [',Floors', 'P1,Position']);
});

test('a deletion does not win over a change unless chosen', () => {
  const b = start(), del = edit(b, j => { j.items = j.items.filter(i => i.id !== 'p1'); }), chg = edit(b, (j, g) => { g('p1').desc = 'x'; });
  for (const [m, t, deleted] of [[del, chg, 'mine'], [chg, del, 'theirs']]) {
    const r = run(b, m, t);
    assert.equal(r.conflicts.length, 1);
    assert.equal(get(r, 'p1').desc, 'x');
    assert.equal(get(run(b, m, t, { [r.conflicts[0].key]: deleted }), 'p1'), undefined);
  }
  assert.equal(get(run(b, del, b), 'p1'), undefined); // only one side touched it: deleted
});

test('a line follows when both ends were moved by different people', () => {
  const def = PID.Symbols.get('pump.centrifugal'), ports = c => PID.Symbols.portsWorld(c, def), b0 = start(), p1 = b0.items[0], p2 = b0.items[1], out = ports(p1)[1], inn = ports(p2)[0];
  const b = edit(b0, j => { j.items.push(line('l2', [[out.x, out.y], [250, out.y], [250, inn.y], [inn.x, inn.y]], { from: { item: 'p1', port: out.id }, to: { item: 'p2', port: inn.id } })); });
  const move = (id, dx, end) => edit(b, (j, g) => { g(id).x += dx; g(id).y += 30; const pts = g('l2').points; if (end) { pts[3][0] += dx; pts[3][1] += 30; pts[2][1] += 30; } else { pts[0][0] += dx; pts[0][1] += 30; pts[1][1] += 30; } });
  const r = run(b, move('p1', -20, false), move('p2', 40, true)), l = get(r, 'l2');
  assert.deepEqual(brief(r), []);
  const a = ports(get(r, 'p1'))[1], z = ports(get(r, 'p2'))[0];
  assert.deepEqual([l.points[0], l.points[l.points.length - 1]].flat().map(Math.round), [a.x, a.y, z.x, z.y].map(Math.round));
  for (let i = 1; i < l.points.length; i++) assert.ok(l.points[i][0] === l.points[i - 1][0] || Math.abs(l.points[i][1] - l.points[i - 1][1]) < 1e-9, 'level or upright');
  assert.equal(r.healed, 1);
});

test('sheets: added by both, changed on a closed sheet, deleted while changed', () => {
  const b = start(), page = (id, name, item) => ({ id, name, sheet: Object.assign(M.defaultSheet(), {}), items: [item] });
  const multi = (j, first, extra) => edit(j, c => { c.sheets = { v: 1, active: first, list: [{ id: first, name: 'Sheet 1', sheet: null, items: null }, extra] }; });
  const m = multi(b, 'A', page('A2', 'Mine', comp('m', 1, 1))), t = multi(b, 'B', page('B2', 'Theirs', comp('t', 1, 1, { props: { linkSheet: 'B' } })));
  const r = run(b, m, t), names = j => j.sheets.list.map(s => s.name);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual([r.doc.sheets.active, names(r.doc).sort(), r.doc.items.length], ['A', ['Mine', 'Sheet 1', 'Theirs'], 4]);
  assert.equal(r.doc.sheets.list.find(s => s.name === 'Theirs').items[0].props.linkSheet, 'A');
  assert.equal(r.doc.sheet.titleBlock.sheetNo, '1 OF 3');
  // both have it now; I have the first sheet open, they the second one and changed it
  const both = r.doc, second = edit(both, c => { const e = c.sheets.list[1]; e.items[0].desc = 'new'; });
  const seen = plain(second), e = seen.sheets.list[1], first = seen.sheets.list[0];
  Object.assign(first, { sheet: seen.sheet, items: seen.items }); seen.sheet = e.sheet; seen.items = e.items; e.sheet = e.items = null; seen.sheets.active = e.id;
  assert.ok(L.equal(second, norm(seen)), 'which sheet is open does not count');
  const mine = edit(both, (c, g) => { g('p1').desc = 'mine'; }), r2 = run(both, mine, norm(seen));
  assert.deepEqual([r2.conflicts.length, r2.doc.sheets.active, get(r2, 'p1').desc, r2.doc.sheets.list[1].items[0].desc], [0, 'A', 'mine', 'new']);
  // I delete the sheet they have changed
  const gone = edit(both, c => { c.sheets.list.splice(1, 1); }), r3 = run(both, gone, second);
  assert.equal(r3.conflicts.length, 1);
  assert.equal(r3.doc.sheets.list.length, 3);
});

test('own symbols: changed by one side it is taken, changed by both it is asked', () => {
  const sym = (n, at) => edit(start(), c => { c.items.push(Object.assign(M.component('pump.centrifugal', 1, 1, {}), { id: 'own', symbol: 's1' })); c.customSymbols = { s1: { name: n, updatedAt: at } }; });
  const b = sym('start', 1), name = r => r.doc.customSymbols.s1.name;
  assert.equal(name(L.merge(b, b, sym('new', 2))), 'new');
  assert.equal(name(L.merge(b, sym('new', 2), b)), 'new');
  const r = L.merge(b, sym('mine', 2), sym('theirs', 3));
  assert.deepEqual([r.conflicts.length, name(r), name(L.merge(b, sym('mine', 2), sym('theirs', 3), { [r.conflicts[0].key]: 'theirs' }))], [1, 'mine', 'theirs']);
  assert.equal(L.equal(sym('a', 1), sym('a', 2)), false);
});

test('values that belong together are one question; a line number is combined by its parts, notes line by line', () => {
  const b = edit(start(), (j, g) => { g('l1').lineNo = '25-GL-102-S1'; j.sheet.notes = ['A', 'B', 'C']; g('l1').props.designP = '6'; g('l1').props.designT = '50'; });
  const m = edit(b, (j, g) => { g('l1').lineNo = '50-GL-102-S1'; j.sheet.notes = ['A', 'B1', 'C']; }), t = edit(b, (j, g) => { g('l1').lineNo = '25-GL-102-S2'; j.sheet.notes = ['X', 'A', 'B', 'C1']; });
  const r = run(b, m, t);
  assert.deepEqual([brief(r), get(r, 'l1').lineNo, plain(r.doc.sheet.notes)], [[], '50-GL-102-S2', ['X', 'A', 'B1', 'C1']]);
  assert.deepEqual(brief(run(b, m, edit(b, (j, g) => { g('l1').lineNo = '80-GL-102-S1'; j.sheet.notes[1] = 'B2'; }))), ['|Notes|B1|B2', '50-GL-102-S1|Line number|50-GL-102-S1|80-GL-102-S1']);
  // half of a design condition from each side would be a third one
  const p = edit(b, (j, g) => { g('l1').props.designP = '10'; }), q = edit(b, (j, g) => { g('l1').props.designT = '120'; }), c = run(b, p, q);
  assert.deepEqual(brief(c), ['25-GL-102-S1|Design pressure / temperature|10 / 50|6 / 120']);
  const took = get(run(b, p, q, () => 'theirs'), 'l1').props;
  assert.deepEqual([took.designP, took.designT], [6, 120]);
  // a new revision is one value too
  const rev = (date, by) => edit(b, j => { j.sheet.revisions = [{ rev: 'B', date, description: 'For approval', by, checked: '', approved: '' }]; });
  const both = run(b, rev('2026-01-01', 'AS'), rev('2026-02-02', 'BK'), () => 'theirs');
  assert.deepEqual([both.conflicts.length, plain(both.doc.sheet.revisions).map(x => `${x.date} ${x.by}`)], [1, ['2026-02-02 BK']]);
});

test('instruments: function from one side, loop from the other; numbers that both have given are named', () => {
  const inst = o => Object.assign(M.component('inst.field', 300, 300, {}), { id: 'i1' }, o);
  const b = edit(start(), j => { j.items.push(inst({ props: { fn: 'PI', loop: '101' }, tag: 'PI-101' })); });
  const m = edit(b, (j, g) => { g('i1').props.fn = 'PT'; g('i1').tag = 'PT-101'; j.items.push(comp('m1', 700, 100, { tag: 'P-9' }), line('m2', [[0, 700], [90, 700]], { lineNo: '50-W-7' })); });
  const t = edit(b, (j, g) => { g('i1').props.loop = '205'; g('i1').tag = 'PI-205'; j.items.push(comp('t1x', 800, 100, { tag: 'p-9 ' }), line('t2x', [[0, 800], [90, 800]], { lineNo: '50-W-8' })); });
  const r = run(b, m, t);
  assert.deepEqual([brief(r), get(r, 'i1').tag], [[], 'PT-205']);
  assert.deepEqual(plain(r.notes), [{ kind: 'Tag', value: 'P-9', ids: [['m1'], ['t1x']] }]);
  assert.deepEqual(plain(run(b, m, b).notes), []);
});

test('lines: a route drawn by hand stays when the other side moved the pump; two drawn by hand are asked', () => {
  const def = PID.Symbols.get('pump.centrifugal'), port = (c, i) => PID.Symbols.portsWorld(c, def)[i], b0 = start(), a = port(b0.items[0], 1), z = port(b0.items[1], 0);
  const b = edit(b0, j => { j.items.push(line('l2', [[a.x, a.y], [250, a.y], [250, z.y], [z.x, z.y]], { from: { item: 'p1', port: a.id }, to: { item: 'p2', port: z.id } })); });
  const by = x => edit(b, (j, g) => { const p = g('l2').points; p[1][0] = x; p[2][0] = x; }), moved = edit(b, (j, g) => { g('p1').y += 40; const p = g('l2').points; p[0][1] += 40; p[1][1] += 40; });
  for (const [m, t] of [[by(300), moved], [moved, by(300)]]) {
    const r = run(b, m, t), l = get(r, 'l2'), at = port(get(r, 'p1'), 1);
    assert.deepEqual([brief(r), l.points[1][0], l.points[0].map(Math.round)], [[], 300, [at.x, at.y].map(Math.round)]);
  }
  assert.deepEqual(run(b, by(300), by(320)).conflicts.map(c => c.field), ['Route']);
  // a branch goes on with the piece that is there after the other side has cut the line
  const h = edit(b0, j => { j.items.push(line('h', [[0, 300], [600, 300]])); });
  const cut = edit(h, (j, g) => { g('h').points = [[0, 300], [200, 300]]; j.items.push(line('h2', [[240, 300], [600, 300]])); });
  const r = run(h, edit(h, j => { j.items.push(line('br', [[450, 300], [450, 600]], { from: { item: 'h', port: 'tee' } })); }), cut);
  assert.deepEqual([brief(r), plain(get(r, 'br').from), plain(get(r, 'br').points)], [[], { item: 'h2', port: 'tee' }, [[450, 300], [450, 600]]]);
});

test('deleted by one side, a new line connected to it by the other: a question, and it stays until then', () => {
  const def = PID.Symbols.get('pump.centrifugal'), b = start(), z = PID.Symbols.portsWorld(b.items[1], def)[0];
  const del = edit(b, j => { j.items = j.items.filter(i => i.id !== 'p2'); }), use = edit(b, j => { j.items.push(line('n1', [[z.x - 90, z.y], [z.x, z.y]], { to: { item: 'p2', port: z.id } })); });
  for (const [m, t, gone] of [[del, use, 'mine'], [use, del, 'theirs']]) {
    const r = run(b, m, t);
    assert.deepEqual([r.conflicts.map(c => c.field), !!get(r, 'p2'), get(r, 'n1').to.item], [['Deleted, but a new line is connected to it'], true, 'p2']);
    const g = run(b, m, t, () => gone);
    assert.deepEqual([get(g, 'p2'), get(g, 'n1').to], [undefined, null]);
  }
});

test('both have made a second sheet: the first one gets the same id on both computers', () => {
  const b = start(), two = (first, id, tag) => edit(b, c => { c.sheets = { v: 1, active: first, list: [{ id: first, name: 'Sheet 1', sheet: null, items: null }, { id, name: id, sheet: M.defaultSheet(), items: [comp(tag, 1, 1)] }] }; });
  const m = two('sX', 'sM', 'm'), t = two('sB', 'sT', 't'), ids = r => r.doc.sheets.list.map(s => s.id).sort();
  assert.deepEqual([ids(run(b, m, t)), ids(run(b, t, m))], [['sB', 'sM', 'sT'], ['sB', 'sM', 'sT']]);
});

test('what was in conflict stays open in a common base, until both sides have decided the same', () => {
  const b = start(), size = v => edit(b, (j, g) => { g('l1').props.size = v; }), a = size('80'), c = size('100'), x = L.common(b, a, c);
  assert.equal(L.merge(x, a, c).conflicts.length, 1);           // each has taken its own value: asked again
  assert.equal(L.merge(x, a, plain(a)).conflicts.length, 0);    // both have decided it the same way
  const n = edit(a, (j, g) => { g('p1').desc = 'x'; }), r = L.merge(x, n, a);
  assert.deepEqual([r.conflicts.length, r.doc.items.find(i => i.id === 'l1').props.size, r.doc.items.find(i => i.id === 'p1').desc], [0, '80', 'x']);
});
