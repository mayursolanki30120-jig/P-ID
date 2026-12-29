/* P&ID Designer — share-lib.js: PID.ShareLib (what a computer knows about a shared project; no DOM; ROADMAP F6)
 * A state is the drawing as it was written to a file: {id, seen, doc}. Its id is '<session>.<n>': a session is one tab that
 * has the project open, n counts what it writes, and every state of a session contains the ones before it.
 * seen = {session: highest n} says which states a drawing contains; the numbers only grow. Two drawings are combined with
 * merge-lib.js, and the base is the newest state that both contain.
 * memory = the states this browser has written or read, newest first: [{id, full}, {id, d}, …]. The first one is stored
 * whole, the others as the difference from their neighbour before them.
 */
(function (PID) {
  'use strict';

  const L = PID.MergeLib;
  const MAX_STATES = 600, MAX_CHARS = 8e6, MAX_SESSIONS = 1000, MAX_TAIL = 20;
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  /* ---------------------------------------------- what a drawing contains --------------------------------- */

  const split = id => { const i = id.lastIndexOf('.'); return [id.slice(0, i), +id.slice(i + 1)]; };
  const validId = id => typeof id === 'string' && /^[a-z0-9]{4,24}\.[1-9]\d{0,8}$/.test(id);
  const includes = (seen, id) => { const [s, n] = split(id); return own(seen, s) && seen[s] >= n; };
  /** Everything of b is in a as well. */
  const covers = (a, b) => Object.keys(b).every(s => own(a, s) && a[s] >= b[s]);
  function join(a, b) {
    const out = Object.assign({}, a);
    for (const s of Object.keys(b)) if (!own(out, s) || out[s] < b[s]) out[s] = b[s];
    return out;
  }
  const plus = (seen, id) => { const [s, n] = split(id); return join(seen, { [s]: n }); };
  function meet(a, b) {
    const out = {};
    for (const s of Object.keys(a)) if (own(b, s)) out[s] = Math.min(a[s], b[s]);
    return out;
  }
  /** Only the newest sessions are kept: a year of daily work does not make the file grow for ever. Their names begin with the time,
   *  so every computer keeps the same ones; else each would miss one of the other and both would write in turn for ever. */
  function newest(seen) {
    const l = Object.entries(seen);
    return l.length > MAX_SESSIONS ? Object.fromEntries(l.sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, MAX_SESSIONS)) : seen;
  }
  /** seen from a file. */
  const readSeen = v => newest(isObj(v) ? Object.fromEntries(Object.entries(v).filter(([s, n]) => validId(`${s}.${n}`))) : {});

  /* ---------------------------------------------- differences --------------------------------------------- */

  const named = l => l.every(x => isObj(x) && typeof x.id === 'string') && new Set(l.map(x => x.id)).size === l.length;

  /** How to make b out of a: undefined (equal) | ['=', value] | ['o', {field: difference}, [fields that go]] |
   *  ['l', [first ones kept, last ones kept, ids between them] or 0 when the order is the same, {id: difference}]. */
  function delta(a, b) {
    if (a === b || L.same(a, b)) return undefined;
    if (isObj(a) && isObj(b)) {
      const set = {}, gone = [];
      for (const k of Object.keys(b)) { const d = own(a, k) ? delta(a[k], b[k]) : ['=', b[k]]; if (d) set[k] = d; }
      for (const k of Object.keys(a)) if (!own(b, k)) gone.push(k);
      return ['o', set, gone];
    }
    if (Array.isArray(a) && Array.isArray(b) && a.length && b.length && named(a) && named(b)) {
      const A = new Map(a.map(x => [x.id, x])), set = {};
      for (const x of b) { const d = A.has(x.id) ? delta(A.get(x.id), x) : ['=', x]; if (d) set[x.id] = d; }
      let p = 0, s = 0;
      while (p < a.length && p < b.length && a[p].id === b[p].id) p++;
      while (s < a.length - p && s < b.length - p && a[a.length - 1 - s].id === b[b.length - 1 - s].id) s++;
      return ['l', p === a.length && p === b.length ? 0 : [p, s, b.slice(p, b.length - s).map(x => x.id)], set];
    }
    return ['=', b];
  }
  function patch(a, d) {
    if (!d) return a;
    if (d[0] === '=') return d[1];
    if (d[0] === 'o') {
      const out = Object.assign({}, a);
      for (const k of Object.keys(d[1])) out[k] = patch(own(a, k) ? a[k] : undefined, d[1][k]);
      for (const k of d[2]) delete out[k];
      return out;
    }
    const A = new Map(a.map(x => [x.id, x])), one = id => (own(d[2], id) ? patch(A.get(id), d[2][id]) : A.get(id)), ids = a.map(x => x.id);
    return (d[1] ? ids.slice(0, d[1][0]).concat(d[1][2], d[1][1] ? ids.slice(-d[1][1]) : []) : ids).map(one);
  }

  /* ---------------------------------------------- memory -------------------------------------------------- */

  /** Entry of a state that stands behind `prev`. A difference is only used when it gives back exactly the same state. */
  function entry(prev, s) {
    const full = JSON.stringify(s);
    if (prev) {
      const d = JSON.stringify(delta(prev, s) || ['o', {}, []]);
      if (d.length < full.length * 0.7 && L.same(patch(prev, JSON.parse(d)), s)) return { id: s.id, d };
    }
    return { id: s.id, full };
  }
  /** fn(state) for one state after the other, the newest first, until fn returns false. */
  function walk(memory, fn) {
    let s = null;
    for (const e of memory) {
      try { s = e.full ? JSON.parse(e.full) : patch(s, JSON.parse(e.d)); } catch (err) { return; } // the rest hangs on this one
      if (fn(s) === false) return;
    }
  }
  /** Add states (newest first). Returns the new memory; the oldest ones are dropped when it gets too large. */
  function remember(memory, states, limit = MAX_CHARS) {
    const have = new Set(memory.map(e => e.id)), fresh = states.filter(s => !have.has(s.id) && have.add(s.id));
    if (!fresh.length) return memory;
    const out = [];
    let prev = null;
    for (const s of fresh) { out.push(entry(prev, s)); prev = s; }
    walk(memory.slice(0, 1), s => { out.push(entry(prev, s)); });
    let chars = 0;
    const all = out.concat(memory.slice(1)), most = PID.clamp(Math.round(4e8 / all[0].full.length), MAX_STATES, 5000); // to go through all of them must not take longer than about two seconds
    const end = all.findIndex((e, i) => i >= most || (i > 0 && (chars += (e.full || e.d).length) > limit));
    return end < 0 ? all : all.slice(0, end);
  }

  /** The states before the newest one, to go into its file as well: whoever reads only every third state of a colleague may
   *  need one of the others as the base for the work of a third person. */
  function tail(memory, chars) {
    const out = [];
    for (const e of memory.slice(1, 1 + MAX_TAIL)) { if (!e.d || (chars -= e.d.length) < 0) break; out.push(e.d); }
    return out;
  }
  /** The state in a file and the ones before it, newest first. */
  function untail(state, list) {
    const out = [state];
    walk([{ full: JSON.stringify(state) }].concat((Array.isArray(list) ? list : []).slice(0, MAX_TAIL).map(d => ({ d: String(d) }))), s => {
      if (!validId(s.id) || !isObj(s.doc) || !Array.isArray(s.doc.items)) return false;
      if (s.id !== state.id) out.push({ id: s.id, seen: readSeen(s.seen), doc: s.doc });
      return true;
    });
    return out;
  }

  /* ---------------------------------------------- what two drawings have in common ------------------------- */

  const EMPTY = { sheet: {}, items: [], settings: {} };

  /** The state to start from when drawings that contain M and T are combined: {doc, seen, exact} or null. exact = nothing
   *  that both contain is missing in it; else what was taken back or deleted since then may come back. */
  function base(memory, M, T, depth = 0) {
    const want = meet(M, T), found = [];
    let best = null;
    walk(memory, s => {
      if (!includes(M, s.id) || !includes(T, s.id)) return true;
      const c = { id: s.id, doc: s.doc, seen: plus(s.seen, s.id) };
      if (covers(c.seen, want)) { best = c; return false; }
      found.push(c);
      return true;
    });
    if (best) return { doc: best.doc, seen: best.seen, exact: true };
    const tops = found.filter(x => !found.some(y => y !== x && includes(y.seen, x.id)));
    if (!tops.length) return null;
    // both sides have combined the same states, each for itself: so does the base. What was in conflict stays open in it,
    // so that a difference between the two answers is seen as one.
    let b = tops[0];
    for (const t of tops.slice(1)) {
      const root = depth < 6 ? base(memory, b.seen, t.seen, depth + 1) : null;
      b = { doc: L.common(root ? root.doc : EMPTY, b.doc, t.doc), seen: join(b.seen, t.seen) };
    }
    return { doc: b.doc, seen: b.seen, exact: covers(b.seen, want) };
  }

  /** Was something newer in the file before? A state that this drawing contains may also have come in by another way, for
   *  example with a copy by e-mail; then the file has just caught up with it. */
  function older(memory, file, id) {
    let was = null;
    walk(memory, s => { if (file.includes(s.id)) was = plus(s.seen, s.id); return !was; });
    return file.length > 0 && (!was || includes(was, id));
  }
  /** What to do with a state from a file. me = {doc, seen, file: [ids the linked file may hold]}.
   *  -> {kind, seen}: 'known' nothing new | 'old' somebody has put an earlier state back | 'same' the drawings are equal |
   *  'merge' (with base, exact) | 'apart' no state in common. 'same' has a base too, when there is one. */
  function plan(memory, me, f) {
    const T = plus(f.seen, f.id), seen = join(me.seen, T);
    if (includes(me.seen, f.id)) return { kind: !me.file.includes(f.id) && older(memory, me.file, f.id) ? 'old' : 'known', seen };
    const b = base(memory, me.seen, T);
    if (L.equal(me.doc, f.doc)) return { kind: 'same', seen, base: b && b.doc };
    return b ? { kind: 'merge', base: b.doc, exact: b.exact, seen } : { kind: 'apart', seen };
  }
  /** Must the drawing be written, when f is what the file holds? Also when only the file does not know what it contains. */
  const outdated = (me, f) => !covers(plus(f.seen, f.id), newest(me.seen)) || !L.equal(me.doc, f.doc);

  PID.ShareLib = { includes, covers, join, plus, validId, readSeen, delta, patch, remember, walk, tail, untail, base, plan, outdated };
})(window.PID);
