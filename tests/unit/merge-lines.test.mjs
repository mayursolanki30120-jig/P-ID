// PID.MergeLines: lines that one side has cut (a valve put in) or joined (a valve deleted), with the editing functions of the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION, 'js/linedata-lib.js', 'js/render.js', 'js/pipes.js', 'js/sheets.js', 'js/merge-lines.js', 'js/merge-lib.js');
const L = PID.MergeLib, M = PID.Model, P = PID.Pipes;
const plain = v => JSON.parse(JSON.stringify(v));
const same = (a, b) => assert.deepEqual(plain(a), plain(b));

/** Change a copy of a drawing as somebody does it on the canvas: fn(tools). */
function edit(json, fn) {
  const d = new PID.Doc(plain(json), { silent: true }), app = PID.app;
  PID.app = { doc: d };
  const find = n => d.items.filter(i => i.tag === n || i.lineNo === n), one = n => { const l = find(n); assert.ok(l.length, `no ${n}`); return l[0]; };
  const remove = ids => { P.beforeDelete(ids); d.remove(ids); };
  const port = (c, n) => PID.Symbols.portsWorld(c, d.symbolDef(c)).find(p => p.id === n);
  const t = {
    d, find, one, remove,
    pump: (tag, x, y) => d.add(M.component('pump.centrifugal', x, y, { tag })),
    line: (no, a, b) => { const [ca, cb] = [one(a), one(b)], q = port(ca, 'out'), z = port(cb, 'in'); return d.add(M.pipe(PID.Route.ortho([q.x, q.y], q.dir, [z.x, z.y], z.dir, {}), 'process', { lineNo: no, from: { item: ca.id, port: 'out' }, to: { item: cb.id, port: 'in' }, props: { size: '50' } })); },
    valve: (tag, x, y = 280) => { const c = d.add(M.component('valve.gate', x, y, { tag })), at = P.findInlineTarget(c); assert.ok(at && P.insertInline(c.id, at), `${tag} is in no line`); return c; },
    del: n => remove(find(n).map(i => i.id)),
    set: (n, v) => find(n).forEach(i => d.update(i.id, i.type === 'pipe' ? { props: Object.assign({}, i.props, v) } : v)),
    move: (n, dx, dy) => { const c = one(n); d.update(c.id, { x: c.x + dx, y: c.y + dy }); P.followComponents([c.id]); },
    turn: n => find(n).forEach(i => P.reverse(i.id)),
  };
  try { fn(t); return plain(L.clean(d.toJSON())); } finally { PID.app = app; }
}
/** "P-1.out > HV-1.in 230/280 480/280 [50]": every line, in the order in which they follow each other from P-1. */
function lines(j) {
  const n = new Map(j.items.map(i => [i.id, i.tag || i.lineNo])), end = c => (c ? `${n.get(c.item) || 'NOTHING'}.${c.port}` : '-');
  return j.items.filter(i => i.type === 'pipe').map(p => `${end(p.from)} > ${end(p.to)} ${p.points.map(q => q.map(v => Math.round(v * 10) / 10).join('/')).join(' ')} [${p.props.size}]`);
}
const tag = (j, n) => j.items.find(i => i.tag === n);
/** Every end that is connected is where its nozzle is. */
function tight(j, name = '') {
  for (const p of j.items) if (p.type === 'pipe') for (const e of ['from', 'to']) {
    const c = p[e] && j.items.find(i => i.id === p[e].item), at = p.points[e === 'from' ? 0 : p.points.length - 1];
    if (!p[e]) continue;
    assert.ok(c, `${name}: ${p.lineNo} hangs on nothing`);
    const q = c.type === 'pipe' ? L && PID.MergeLines.nearest(c.points, at) : PID.Symbols.portsWorld(c, PID.Symbols.get(c.symbol)).find(o => o.id === p[e].port);
    assert.ok(c.type === 'pipe' ? q.d < 0.7 : Math.hypot(q.x - at[0], q.y - at[1]) < 0.7, `${name}: ${p.lineNo} ${e} ends at ${at}, not at ${n(c)}`);
  }
  function n(c) { return c.tag || c.lineNo; }
}
/** Merge as both computers see it: the result of the first one; without a question both have the same. */
function both(b, m, t, choose) {
  const r = L.merge(plain(b), plain(m), plain(t), choose), o = L.merge(plain(b), plain(t), plain(m)), doc = plain(r.doc), other = plain(o.doc);
  tight(doc, 'here'); tight(other, 'there');
  const set = j => j.items.map(i => JSON.stringify(i)).sort();
  if (!r.conflicts.length && !o.conflicts.length) same(set(doc), set(other));
  assert.ok(L.equal(plain(L.merge(plain(t), plain(doc), plain(t)).doc), doc), 'nothing is left to do after it');
  return { doc, lines: lines(doc), asked: plain(r.conflicts).map(c => `${c.item}|${c.field}|${c.mine}|${c.theirs}`), keys: plain(r.conflicts).map(c => c.key), notes: plain(r.notes) };
}
const start = fn => edit(M.defaultDoc(), t => { t.pump('P-1', 200, 300); t.pump('P-2', 800, 300); t.line('L1', 'P-1', 'P-2'); if (fn) fn(t); });

test('both put a valve into the same line: they stand in it one behind the other', () => {
  const b = start(), far = both(b, edit(b, t => t.valve('HV-A', 600)), edit(b, t => t.valve('HV-B', 400)));
  same(far.asked, []);
  same(far.lines, ['P-1.out > HV-B.in 230/280 380/280 [50]', 'HV-B.out > HV-A.in 420/280 580/280 [50]', 'HV-A.out > P-2.in 620/280 750/280 750/300 770/300 [50]']);
  // at the very same place: side by side
  const r = both(b, edit(b, t => t.valve('HV-A', 500)), edit(b, t => t.valve('HV-B', 500))), [x, y] = [tag(r.doc, 'HV-A').x, tag(r.doc, 'HV-B').x];
  assert.ok(Math.abs(x - y) >= 40, `${x} and ${y}`);
  assert.equal(r.lines.length, 3);
});

test('a valve put in here, the line changed there: both pieces get it', () => {
  const b = start(), m = edit(b, t => t.valve('HV-A', 500));
  same(both(b, m, edit(b, t => t.set('L1', { size: '80' }))).lines, ['P-1.out > HV-A.in 230/280 480/280 [80]', 'HV-A.out > P-2.in 520/280 750/280 750/300 770/300 [80]']);
  // moved to another place: the valve stands where the line runs now
  const r = both(b, m, edit(b, t => { const l = t.one('L1'); t.d.update(l.id, { points: [[230, 280], [250, 280], [250, 400], [750, 400], [750, 300], [770, 300]] }); }));
  same([r.asked, tag(r.doc, 'HV-A').y - 280, r.lines], [[], 120, ['P-1.out > HV-A.in 230/280 250/280 250/400 480/400 [50]', 'HV-A.out > P-2.in 520/400 750/400 750/300 770/300 [50]']]);
  // the pump at its end was moved
  same(both(b, m, edit(b, t => t.move('P-2', 50, 100))).lines, ['P-1.out > HV-A.in 230/280 480/280 [50]', 'HV-A.out > P-2.in 520/280 750/280 750/400 820/400 [50]']);
});

test('a valve deleted here, the line changed there: one line with the changes', () => {
  const b = start(t => t.valve('HV-1', 500)), m = edit(b, t => t.del('HV-1'));
  same(both(b, m, edit(b, t => t.set('L1', { size: '80' }))).lines, ['P-1.out > P-2.in 230/280 750/280 750/300 770/300 [80]']);
  same(both(b, m, edit(b, t => t.del('HV-1'))).lines, ['P-1.out > P-2.in 230/280 750/280 750/300 770/300 [50]']);
  same(both(b, m, edit(b, t => t.valve('HV-2', 650))).lines, ['P-1.out > HV-2.in 230/280 630/280 [50]', 'HV-2.out > P-2.in 670/280 750/280 750/300 770/300 [50]']);
});

test('a valve deleted here, worked on there: one question, and it comes back into its line', () => {
  const b = start(t => t.valve('HV-1', 500)), m = edit(b, t => { t.del('HV-1'); t.set('L1', { fluid: 'WATER' }); });
  const whole = ['P-1.out > P-2.in 230/280 750/280 750/300 770/300'], two = (a, c) => [`P-1.out > HV-1.in 230/280 480/280 [${a}]`, `HV-1.out > P-2.in 520/280 750/280 750/300 770/300 [${c}]`];
  for (const [t, item, kept, gone] of [
    [edit(b, x => x.set('HV-1', { desc: 'Drain' })), 'HV-1', two(50, 50), `${whole} [50]`],
    [edit(b, x => { const l = x.find('L1')[1]; x.d.update(l.id, { props: Object.assign({}, l.props, { size: '25' }) }); }), 'L1', two(50, 25), `${whole} [50]`], // only the piece behind it: a join would lose it
  ]) {
    const r = both(b, m, t), back = both(b, t, m);
    same([r.asked, r.lines], [[`${item}|Deleted or changed|Deleted|Kept, with changes`], kept]);
    same([back.asked, back.lines], [[`${item}|Deleted or changed|Kept, with changes|Deleted`], kept]);
    assert.ok(r.doc.items.filter(i => i.type === 'pipe').every(i => i.props.fluid === 'WATER'));
    same(both(b, m, t, { [r.keys[0]]: 'mine' }).lines, [gone]);
  }
});

test('a pump deleted here, moved there: when it stays it has its lines again', () => {
  const b = start(), m = edit(b, t => t.del('P-2')), t = edit(b, x => x.move('P-2', 0, 100)), r = both(b, m, t);
  same([r.asked, r.lines], [['P-2|Deleted or changed|Deleted|Kept, with changes'], ['P-1.out > P-2.in 230/280 750/280 750/400 770/400 [50]']]);
  same(both(b, m, t, { [r.keys[0]]: 'mine' }).lines, ['P-1.out > - 230/280 750/280 750/400 770/400 [50]']);
});

test('one piece of a line deleted here, the valve beside it taken out there: the other piece stays', () => {
  const b = start(t => t.valve('HV-1', 500)), t = edit(b, x => x.del('HV-1'));
  same(both(b, edit(b, x => x.remove([x.find('L1')[0].id])), t).lines, ['- > P-2.in 520/280 750/280 750/300 770/300 [50]']);
  same(both(b, edit(b, x => x.remove([x.find('L1')[1].id])), t).lines, ['P-1.out > - 230/280 480/280 [50]']);
});

test('a line turned round here is the same line there', () => {
  const b = start(), m = edit(b, t => t.turn('L1')), back = 'P-2.in > P-1.out';
  same(both(b, m, edit(b, t => { t.move('P-2', 50, 0); t.set('L1', { size: '80' }); })).lines, [`${back} 820/300 750/300 750/280 230/280 [80]`]);
  same(both(b, m, edit(b, t => t.valve('HV-A', 500))).lines, ['HV-A.in > P-1.out 480/280 230/280 [50]', 'P-2.in > HV-A.out 770/300 750/300 750/280 520/280 [50]']);
  same(both(b, edit(m, t => t.valve('HV-A', 500)), edit(b, t => t.valve('HV-B', 400))).lines.length, 3);
  const gone = both(b, m, edit(b, t => t.del('L1')));
  same(gone.asked, ['L1|Deleted or changed|Kept, with changes|Deleted']);
});

test('numbers of a line that was cut are not given twice; the same new number is', () => {
  const b = start(), m = edit(b, t => { t.valve('HV-A', 600); t.pump('P-9', 100, 700); }), t = edit(b, x => { x.valve('HV-B', 400); x.pump('P-9', 300, 700); });
  const r = both(b, m, t);
  same(r.notes.map(n => `${n.kind} ${n.value} ${n.ids.map(l => l.length)}`), ['Tag P-9 1,1']);
  same(L.stillTwice(plain(r.doc), r.notes).length, 1);
  same(L.stillTwice(edit(r.doc, x => x.set('P-9', { tag: 'P-10' })), r.notes), []);
});

test('connectors between two sheets agree with each other after a merge', () => {
  const link = (id, x, sheet, item) => Object.assign(M.component('conn.offpage.to', x, 100, { tag: '' }), { id, props: { ref: '', dwg: '', linkSheet: sheet, linkItem: item } });
  const make = (one, two) => { const j = plain(M.defaultDoc()); j.items = one; j.sheets = { v: 1, active: 'sh_1', list: [{ id: 'sh_1', name: 'Sheet 1', sheet: null, items: null }, { id: 'sh_2', name: 'Sheet 2', sheet: plain(j.sheet), items: two }] }; return plain(L.clean(j)); };
  const free = make([link('a', 100, '', ''), link('a2', 300, '', '')], [link('b', 100, '', ''), link('b2', 300, '', '')]);
  const tie = (j, x, y) => { const c = plain(j), at = (l, id) => l.find(i => i.id === id).props; Object.assign(at(c.items, x), { linkSheet: 'sh_2', linkItem: y }); Object.assign(at(c.sheets.list[1].items, y), { linkSheet: 'sh_1', linkItem: x }); return c; };
  const ends = j => [...j.items, ...j.sheets.list[1].items].map(i => `${i.id}>${(i.props && i.props.linkItem) || '-'}`);
  // one links a with b, the other a with b2: one link is left, and nobody points at a connector that points elsewhere
  const r = L.merge(plain(free), tie(free, 'a', 'b'), tie(free, 'a', 'b2')), l = ends(plain(r.doc));
  same(l.filter(x => !x.endsWith('-')).length, 2);
  for (const x of l) { const [p, q] = x.split('>'); if (q !== '-') assert.ok(l.includes(`${q}>${p}`), l.join(' ')); }
  // a sheet deleted here that stays because somebody works on it has its links again
  const linked = tie(free, 'a', 'b'), del = plain(linked);
  del.sheets.list.pop(); Object.assign(del.items.find(i => i.id === 'a').props, { linkSheet: '', linkItem: '' });
  const work = plain(linked); work.sheets.list[1].items.push(Object.assign(M.text(5, 5, 'NEW'), { id: 't' }));
  const k = L.merge(plain(linked), del, work);
  same(plain(k.conflicts).map(c => c.field), ['Sheet deleted or changed']);
  same(ends(plain(k.doc)), ['a>b', 'a2>-', 'b>a', 'b2>-', 't>-']);
});

test('random changes on both sides: nothing is lost, every end is on its nozzle, both computers end with the same', () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const act = (t, who, k) => {
    const pipes = t.d.pipes(), l = pipes[rnd(pipes.length)], comps = t.d.items.filter(i => i.type === 'component'), c = comps[rnd(comps.length)];
    switch (rnd(7)) {
      case 0: case 1: { if (!l) return; const at = l.points[0], z = l.points[1], q = [(at[0] + z[0]) / 2, (at[1] + z[1]) / 2], v = t.d.add(M.component('valve.gate', Math.round(q[0]), q[1], { tag: `HV-${who}${k}`, rot: at[0] === z[0] ? 90 : 0 })), hit = P.findInlineTarget(v); if (!hit || !P.insertInline(v.id, hit)) t.d.remove([v.id]); return; }
      case 2: if (c && c.symbol === 'valve.gate') t.remove([c.id]); return;
      case 3: if (c) t.move(c.tag, 0, (rnd(5) - 2) * 10); return;
      case 4: if (l) t.set(l.lineNo, { size: `${who === 'A' ? 80 : 100}` }); return;
      case 5: if (c) t.set(c.tag, { desc: `${who}${k}` }); return;
      default: if (l) P.reverse(l.id); return;
    }
  };
  for (let n = 0; n < 120; n++) {
    const b = start(t => { t.pump('P-3', 800, 600); t.line('L2', 'P-2', 'P-3'); if (n % 2) t.valve('HV-1', 500); });
    const [m, t] = ['A', 'B'].map(who => edit(b, x => { for (let k = 0; k < 1 + n % 3; k++) act(x, who, k); })), ids = new Set(b.items.map(i => i.id));
    try { tight(m); tight(t); } catch (e) { continue; } // the drawing had it before (a valve pushed against a nozzle)
    const r = both(b, m, t);
    for (const s of [m, t]) for (const i of s.items) if (i.type === 'component' && !ids.has(i.id)) assert.ok(r.doc.items.some(x => x.id === i.id), `drawing ${n}: ${i.tag} is lost`);
  }
});
