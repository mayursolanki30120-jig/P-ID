// PID.ShareLib: one project on several computers (ROADMAP F6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION, 'js/linedata-lib.js', 'js/merge-lines.js', 'js/merge-lib.js', 'js/share-lib.js');
const S = PID.ShareLib, L = PID.MergeLib;
const plain = v => JSON.parse(JSON.stringify(v));
const drawing = items => ({ schema: 3, sheet: { notes: ['A'] }, items, settings: { gridSize: 10 }, customSymbols: {} });
const item = (id, o) => Object.assign({ id, type: 'text', a: '', b: '', c: '' }, o);
function random(seed) { // mulberry32
  let t = seed >>> 0;
  const next = () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r; return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
  return { next, chance: p => next() < p, pick: a => a[Math.floor(next() * a.length)] };
}

test('a difference gives back exactly the other drawing', () => {
  const r = random(1), a = drawing([1, 2, 3, 4, 5, 6].map(n => item(`i${n}`, { points: [[n, 1], [2, 3]] })));
  a.sheets = { v: 1, active: 's1', list: [{ id: 's1', name: 'One', items: null }, { id: 's2', name: 'Two', items: [item('z')] }] };
  for (let i = 0; i < 400; i++) {
    const b = plain(a), at = () => Math.floor(r.next() * b.items.length);
    for (let k = 0; k < 3; k++) r.pick([() => b.items.splice(at(), 1), () => b.items.splice(at(), 0, item(`n${i}_${k}`)), () => { b.items[at()].points = [[i, 2]]; }, () => { b.items[at()].a = null; }, () => { delete b.items[at()].b; }, () => { b.sheets.list.push({ id: `p${i}_${k}`, items: [item('y')] }); }, () => { b.sheets.list.reverse(); }, () => { b.sheets.list.forEach(p => { if (p.items) p.items = p.items.concat(item(`q${k}`)); }); }, () => { b.sheets = { list: [] }; }, () => { b.settings['-'] = [1]; }, () => { b.items = []; b.items.push(item('only')); }])();
    const d = JSON.parse(JSON.stringify(S.delta(a, b) || null));
    assert.deepEqual(plain(S.patch(a, d)), b);
  }
  assert.equal(S.delta(a, plain(a)), undefined);
  const b = plain(a); b.items[3].a = 'x'; b.items.push(item('new'));
  assert.ok(JSON.stringify(S.delta(a, b)).length < 200); // only what is different
});

test('the memory gives every state back, forgets the oldest and survives damage', () => {
  let m = [];
  const states = [];
  for (let n = 1; n <= 30; n++) { states.unshift({ id: `aaaa.${n}`, seen: n > 1 ? { aaaa: n - 1 } : {}, doc: drawing(Array.from({ length: 20 }, (_, i) => item(`i${i}`, { a: i === n ? 'x' : '' }))) }); m = S.remember(m, [states[0]]); }
  const all = mem => { const out = []; S.walk(mem, s => { out.push(plain(s)); }); return out; };
  assert.deepEqual(all(m), states);
  assert.equal(m.filter(e => e.full).length, 1);
  assert.equal(S.remember(m, [states[4]]), m); // known already
  const some = S.remember(m, [{ id: 'bbbb.1', seen: { aaaa: 30 }, doc: drawing([]) }], 2500);
  assert.ok(some.length > 2 && some.length < 30);
  assert.deepEqual(all(some).slice(1), states.slice(0, some.length - 1));
  m[10] = { id: m[10].id, d: '{"broken' };
  assert.deepEqual(all(m), states.slice(0, 10)); // what hangs on the broken one is gone, the rest is right
  // a file takes the last ones along
  const past = S.tail(S.remember([], states), 1e5), back = S.untail(states[0], past);
  assert.deepEqual([past.length, plain(back)], [20, states.slice(0, 21)]);
  assert.equal(S.untail(states[0], [past[0], '["o",{"id":["=","../x"]},[]]', past[1]]).length, 2);
  // a file cannot smuggle in names of built-in things
  assert.deepEqual(plain(S.readSeen(JSON.parse('{"__proto__":5,"aaaa":2,"bbbb":-1,"cccc":"9","x y":3,"dddd":1.5}'))), { aaaa: 2, cccc: '9' });
});

test('what to do with a file', () => {
  const doc0 = drawing([item('i1'), item('i2')]), s1 = { id: 'aaaa.1', seen: {}, doc: doc0 }, mem = S.remember([], [s1]);
  const mine = plain(doc0); mine.items[0].a = 'mine';
  const me = { doc: mine, seen: { aaaa: 1 }, file: ['aaaa.1'] }, theirs = plain(doc0); theirs.items[1].a = 'theirs';
  const kind = f => S.plan(mem, me, f).kind;
  assert.equal(kind(s1), 'known');
  assert.equal(kind({ id: 'bbbb.1', seen: { aaaa: 1 }, doc: mine }), 'same');
  const p = S.plan(mem, me, { id: 'bbbb.1', seen: { aaaa: 1 }, doc: theirs });
  assert.deepEqual([p.kind, p.exact, plain(p.base), plain(p.seen)], ['merge', true, doc0, { aaaa: 1, bbbb: 1 }]);
  assert.equal(kind({ id: 'bbbb.1', seen: {}, doc: theirs }), 'apart');
  assert.equal(S.plan(mem, Object.assign({}, me, { seen: { aaaa: 3 }, file: ['aaaa.3'] }), s1).kind, 'old');
  // the file held cccc.1 and holds aaaa.2 now, which has come in with a copy before: nobody has put an old file back
  const mem2 = S.remember(mem, [{ id: 'cccc.1', seen: { aaaa: 1 }, doc: doc0 }]), had = { doc: mine, seen: { aaaa: 3, cccc: 1 }, file: ['cccc.1'] };
  assert.deepEqual(['aaaa.2', 'aaaa.1'].map(id => S.plan(mem2, had, { id, seen: {}, doc: doc0 }).kind), ['known', 'old']);
  assert.equal(S.plan(mem, Object.assign({}, me, { seen: { aaaa: 3 } }), { id: 'bbbb.1', seen: { aaaa: 2 }, doc: theirs }).exact, false); // aaaa.2 is not remembered
  assert.deepEqual([S.outdated(me, { id: 'bbbb.1', seen: { aaaa: 1 }, doc: mine }), S.outdated(me, { id: 'bbbb.1', seen: {}, doc: mine }), S.outdated(me, { id: 'bbbb.1', seen: { aaaa: 1 }, doc: theirs })], [false, true, true]);
});

/* Computers that work on one project, with everything that can come in between. The code of share.js and filelink.js in
 * small: memory, stored drawing and file are written in the same order. known = every change that a drawing has taken in. */
function world(seed, { cloud, copies, crashes, limit, watch }) {
  const r = random(seed), log = [], ops = [], show = c => { if (watch) log[log.length - 1] += `   [${watch}: ${JSON.stringify(c.doc.items.find(i => i.id === watch) || null)}]`; }, stateKnown = new Map(), count = { writes: 0, merges: 0, inexact: 0, asked: 0, needless: 0 };
  // three people can answer in a circle: a rather than b, b rather than c, c rather than a. Then nobody can say what is
  // right, only that all have the same in the end. In the other half of the runs they prefer what was typed last.
  const questions = new Set(), anyhow = seed % 2 === 0;
  let session = 0;
  const server = { text: null, v: 0 }, one = { text: null }, mail = [];
  const start = drawing([item('i1', { a: 'o0' }), item('i2', { a: 'o0' }), item('i3', { a: 'o0' })]);
  const pcs = ['P', 'Q', 'R'].slice(0, r.pick([2, 2, 3])).map(name => ({ name, mem: [], disk: cloud ? { text: null } : one, base: 0, changed: false }));
  const open = c => { Object.assign(c, plain(c.saved), { known: new Set(c.saved.known), s: `s${String(++session).padStart(4, '0')}`, n: 0 }); };
  const save = c => { c.saved = { doc: plain(c.doc), seen: plain(c.seen), file: c.file.slice(), known: [...c.known] }; };
  const state = c => { const s = plain({ id: `${c.s}.${++c.n}`, seen: c.seen, doc: c.doc }); c.seen = plain(S.plus(c.seen, s.id)); stateKnown.set(s.id, new Set(c.known)); c.mem = S.remember(c.mem, [s], limit); return Object.assign({}, s, { past: S.tail(c.mem, 1e5) }); };
  function write(c, crash) {
    const s = state(c);
    if (crash === 1) { log.push(`${c.name} crashes before saving`); return open(c); }
    c.file = c.file.slice(-1).concat(s.id); save(c);
    if (crash === 2) { log.push(`${c.name} crashes before writing`); return open(c); }
    c.disk.text = JSON.stringify(s); c.changed = true; count.writes++;
    log.push(`${c.name} writes ${s.id} ${JSON.stringify(s.seen)}`);
    if (crash === 3) { log.push(`${c.name} crashes after writing`); return open(c); }
    c.file = [s.id];
    return undefined;
  }
  function take(c, text, copy) {
    const f = JSON.parse(text);
    c.mem = S.remember(c.mem, S.untail({ id: f.id, seen: f.seen, doc: f.doc }, f.past), limit);
    const p = S.plan(c.mem, c, f);
    log.push(`${c.name} reads ${f.id}: ${p.kind}${p.exact === false ? ' (not exact)' : ''}`);
    if (p.kind === 'merge') {
      count.merges++; if (!p.exact) count.inexact++;
      const m = L.merge(p.base, c.doc, f.doc, (key, a, b) => { // who is asked takes the value that was typed by somebody who knew the other one
        const A = ops.find(o => `o${o.n}` === a), B = ops.find(o => `o${o.n}` === b), later = typeof a !== 'string' || typeof b !== 'string' || !(A || B) ? '' : !B || (A && A.known.has(B.n)) ? 'mine' : !A || B.known.has(A.n) ? 'theirs' : '';
        if (later) count.needless++;
        return later || (anyhow || !A || !B ? r.pick(['mine', 'theirs']) : A.n > B.n ? 'mine' : 'theirs');
      });
      count.asked += m.conflicts.length;
      c.doc = plain(m.doc);
      m.conflicts.forEach(q => q.key.split('/').forEach(k => questions.add(k)));
      for (const q of m.conflicts) { // to delete or to keep an item is a decision of somebody who knows both sides
        const id = q.key.split('/').pop(), what = c.doc.items.some(i => i.id === id) ? 'keep' : 'del';
        if (q.field === 'Deleted or changed') { ops.push({ n: ops.length + 1, what, item: id, field: 'a', known: new Set([...c.known, ...stateKnown.get(f.id)]) }); c.known.add(ops.length); log.push(`  o${ops.length}: ${what} ${id}`); }
      }
    } else if (p.kind === 'apart') { // the person decides which drawing stays
      if (!limit) throw new Error('no common state');
      count.inexact++;
      if (r.chance(0.5)) { c.doc = f.doc; p.seen = S.plus(f.seen, f.id); }
    }
    c.seen = plain(p.seen);
    stateKnown.get(f.id).forEach(o => c.known.add(o));
    if (!copy) c.file = [f.id];
    return f;
  }
  function look(c, crash) {
    if (!c.disk.text) return write(c, crash);
    const f = take(c, c.disk.text);
    return S.outdated(c, f) ? write(c, crash) : undefined;
  }
  function sync(c) { // what OneDrive does with the copy of the file on this computer
    if (!cloud) return;
    if (c.changed && server.v === c.base) { server.text = c.disk.text; c.base = ++server.v; c.changed = false; log.push(`${c.name} uploads`); } else if (server.v !== c.base) {
      if (c.changed && r.chance(0.5)) { server.text = c.disk.text; c.base = ++server.v; log.push(`${c.name} uploads over the other one`); } else { c.disk.text = server.text; c.base = server.v; log.push(`${c.name} downloads${c.changed ? ', its own file is put aside' : ''}`); }
      c.changed = false;
    }
  }
  function edit(c) {
    const it = r.pick(c.doc.items.length ? c.doc.items : [null]), n = ops.length + 1, what = !it || r.chance(0.2) ? 'add' : r.chance(0.2) ? 'del' : 'set', field = what === 'set' ? r.pick(['a', 'b', 'c']) : 'a';
    const op = { n, what, item: what === 'add' ? `n${n}` : it.id, field, known: new Set(c.known) };
    if (what === 'add') c.doc.items.splice(Math.floor(r.next() * (c.doc.items.length + 1)), 0, item(op.item, { a: `o${n}` }));
    else if (what === 'del') c.doc.items = c.doc.items.filter(x => x !== it);
    else it[field] = `o${n}`;
    ops.push(op); c.known.add(n);
    log.push(`${c.name} ${what} ${op.item}.${field} = o${n}`);
  }
  const first = { doc: start, seen: {}, file: [], known: [] };
  pcs.forEach((c, i) => { c.saved = first; open(c); if (!i) { write(c); sync(c); } else { sync(c); const f = JSON.parse(c.disk.text); c.mem = S.remember([], [f]); c.doc = f.doc; c.seen = plain(S.plus(f.seen, f.id)); c.file = [f.id]; } save(c); });
  const steps = 10 + Math.floor(r.next() * (+process.env.STEPS || 40));
  for (let i = 0; i < steps; i++) {
    const c = r.pick(pcs), x = r.next();
    if (x < 0.45) edit(c);
    else if (x < 0.75) look(c, crashes && r.chance(0.2) ? r.pick([1, 2, 3]) : 0);
    else if (x < 0.85) sync(c);
    else if (x < 0.9) save(c);
    else if (x < 0.95 && copies) { if (r.chance(0.5) || !mail.length) { mail.push(JSON.stringify(state(c))); save(c); log.push(`${c.name} sends a copy`); } else take(c, r.pick(mail), true); } else if (crashes) { log.push(`${c.name} restarts`); open(c); }
    show(c);
  }
  // everybody is online again, nobody changes anything
  let quiet = 0, rounds = 0;
  while (quiet < 2 && rounds++ < 40) { const n = count.writes; for (const c of pcs) { sync(c); look(c); show(c); sync(c); } quiet = count.writes === n ? quiet + 1 : 0; }
  return { pcs, ops, log, count, rounds, questions, anyhow };
}
/** What must be true in the end; '' when it is. */
function verdict(w) {
  const [a, ...others] = w.pcs;
  if (w.rounds > 30) return 'they write for ever';
  for (const c of others) if (!L.equal(a.doc, c.doc)) return `${a.name} and ${c.name} have different drawings`;
  if (w.anyhow) return '';
  const items = new Map(a.doc.items.map(i => [i.id, i])), done = o => a.known.has(o.n);
  for (const o of w.ops) {
    const it = items.get(o.item), later = w.ops.filter(p => p.item === o.item && done(p) && p !== o);
    if (!done(o)) continue; // lost with a crash before anything was saved
    if (o.what === 'del' && it && !later.some(p => !o.known.has(p.n))) return `${o.item} was deleted and came back`;
    if (o.what !== 'del' && o.what !== 'keep' && !it && !w.ops.some(p => p.item === o.item && p.what === 'del' && done(p) && !o.known.has(p.n))) return `${o.item} is gone`;
    if (o.what === 'set' && it && it[o.field] !== `o${o.n}` && !later.some(p => p.what === 'del' && p.known.has(o.n))) {
      const now = w.ops.find(p => `o${p.n}` === it[o.field]);
      // an item that somebody deleted can come back as somebody else had it; without a question about it, that would be a loss
      if ((!now || o.known.has(now.n)) && !(later.some(p => p.what === 'del') && w.questions.has(o.item))) return `o${o.n} on ${o.item}.${o.field} was lost, there is ${it[o.field] || 'nothing'}`;
    }
  }
  return '';
}

for (const [name, o, runs] of [['one file on a network drive', {}, 250], ['with crashes', { crashes: true }, 250], ['a synchronized folder', { cloud: true }, 300], ['a synchronized folder, crashes and copies by e-mail', { cloud: true, crashes: true, copies: true }, 400], ['with room for a few states only', { cloud: true, crashes: true, copies: true, limit: 1500 }, 120]]) {
  test(`nothing is lost, everybody ends with the same drawing: ${name}`, () => {
    let inexact = 0, merges = 0, asked = 0, needless = 0;
    for (let seed = 1; seed <= runs * (+process.env.TIMES || 1); seed++) {
      const w = world(seed, o), bad = verdict(w);
      inexact += w.count.inexact; merges += w.count.merges; asked += w.count.asked; needless += w.count.needless;
      if (bad && (!w.count.inexact || /for ever|different/.test(bad))) assert.fail(`seed ${seed}: ${bad}\n${w.log.join('\n')}`);
    }
    assert.ok(merges > runs, `${merges} merges`);
    if (o.limit) { assert.ok(inexact > 0); return; }
    assert.ok(inexact <= merges * 0.002, `${inexact} of ${merges} merges without the exact base`);
    assert.ok(needless <= asked * 0.02, `${needless} of ${asked} questions were needless`);
    if (process.env.SHOW) console.log(name, { merges, inexact, asked, needless });
  });
}
