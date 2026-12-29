/* P&ID Designer — merge-lib.js: PID.MergeLib (two people changed the same project; no DOM; ROADMAP F6)
 * merge(base, mine, theirs, choose, sheet) -> {doc, conflicts, notes, mine, theirs, healed, sheetGone}: a three-way merge of drawing JSON.
 * base is the last state both sides had. What only one side changed is taken from that side, per field and not per item.
 * A field that both changed to different values is a conflict: {key, sheet, item, field, base, mine, theirs, value};
 * choose[key] or choose(key, own value, other value) = 'mine' | 'theirs' | {value} decides it. Without a choice the own value
 * stays, and a deletion never wins over a change. choose.kept = keys of items and sheets of `mine` that stay although they are
 * deleted in `theirs`. notes = numbers that both sides have given at the same time, healed = line ends put right, mine and theirs =
 * how much each side changed: {added, removed, changed} items, other = settings, sheets and title blocks. sheet = id of the sheet of
 * `mine` that is to be open in the result, else the one that is open in it; sheetGone: it was deleted, and the one next to it is open.
 * common(base, a, b) -> what two drawings that both sides have combined have in common; where the two were in conflict it
 * says so, and a later merge asks again unless both sides have decided it the same way.
 * Lines that one side has cut (a valve put in) or joined: js/merge-lines.js.
 */
(function (PID) {
  'use strict';

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = v => (v === null || v === undefined ? '' : String(v));
  const NONE = undefined;

  /** Equal content; a missing field and an undefined one are the same, the order of fields does not matter. */
  function same(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a !== a && b !== b;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !same(a[i], b[i])) return false; return true; }
    let n = 0;
    for (const k in a) { const x = a[k], y = b[k]; if (x !== y && !same(x, y)) return false; if (x !== undefined) n++; }
    for (const k in b) if (b[k] !== undefined) n--;
    return n === 0;
  }

  /* ---------------------------------------------- texts ---------------------------------------------------- */

  // fields that only make sense together: half of a position from each side would be a third position
  const GROUPS = { $route: ['points', 'from', 'to'], $pos: ['x', 'y', 'rot', 'flipX', 'flipY', 'scale', 'w', 'h'], $label: ['labelPos', 'labelDx', 'labelDy'] };
  const INNER = { // the same inside a field, or inside every element of a list: 'list*'
    props: { $design: ['designP', 'designT'], $test: ['testP', 'testMedium'], $tracing: ['tracing', 'traceT'], $insulation: ['insulation', 'insThk'], $link: ['linkSheet', 'linkItem'] },
    proc: { $flow: ['q', 'qb'] }, sheet: { $size: ['size', 'orientation', 'width', 'height'] }, tags: { $format: ['format', 'area', 'digits'] },
    'classes*': { $limits: ['rating', 'group', 'tMin', 'tMax', 'pt'] }, 'revClouds*': { $pos: ['x', 'y', 'w', 'h'] },
    'nozzles*': { $pos: ['x', 'y', 'dir', 'len'] }, header: { $layout: ['height', 'spacing', 'side'] },
  };
  const GROUPED = new Set([GROUPS].concat(Object.values(INNER)).flatMap(g => Object.keys(g)));
  const NAMES = { $project: 'Project', $design: 'Design pressure / temperature', $test: 'Test pressure / medium', $tracing: 'Tracing', $insulation: 'Insulation', $link: 'Linked connector', $flow: 'Flow', $size: 'Sheet size', $limits: 'Rating and limits', $format: 'Tag format', $route: 'Route', $pos: 'Position', $label: 'Label position', $layout: 'Header layout', lineNo: 'Line number', desc: 'Description', $order: 'Order', tbTemplate: 'Title block template' };
  // how this person likes to draw: never worth a question
  const QUIET = new Set(['snap', 'showGrid', 'gridSize', 'lineJumps', 'defaultLineType', 'wheel', 'tagStart', 'healOnDelete']);
  const WHOLE = new Set(['tbTemplate', 'pt', 'stress', 'floors']); // one value: a mixture of two would be a third one (equipment knows its floor by the place in the list)
  const SETS = new Set(['reserved', 'retired']);          // lists of things without a name: the content is the name
  const LINES = new Set(['notes']);                       // numbered texts
  const ROWS = new Set(['revisions']);                    // a new entry is one value: not "Rev B" of one person with the date of another
  const AUTO_SHEETNO = /^\s*\d+\s*(OF|\/)\s*\d+\s*$/i;

  function fieldName(path) {
    const key = path[path.length - 1] || '';
    if (path[path.length - 2] === '$project') return `Project ${key}`;
    const known = NAMES[key] || (PID.LineDataLib && PID.LineDataLib.LABELS && PID.LineDataLib.LABELS[key]);
    if (known) return str(known);
    const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  function itemName(it) {
    if (!it) return '';
    const def = it.symbol && PID.Symbols && PID.Symbols.get(it.symbol);
    return str(it.tag || it.lineNo || (it.type === 'text' ? it.text : '') || it.title || (def && def.name) || { pipe: 'Line without a number', shape: 'Shape' }[it.type] || 'Item').slice(0, 60);
  }
  /** A value as a short text for the question. */
  function show(v, key) {
    if (v === undefined || v === null || v === '') return '(empty)';
    if (v.$open) return '(changed by both)';
    if (v === true) return 'Yes';
    if (v === false) return 'No';
    if (key === '$route' && v.points) return `${v.points.length} points, from ${v.points[0].map(Math.round).join('/')} to ${v.points[v.points.length - 1].map(Math.round).join('/')}`;
    if (key === '$pos') return `x ${Math.round(v.x)}, y ${Math.round(v.y)}${v.rot ? `, turned ${v.rot}°` : ''}`;
    if (key === 'tbTemplate' && v.name) return v.name;
    const list = Array.isArray(v) ? v : GROUPED.has(key) || ROWS.has(key) ? Object.values(v) : null;
    const t = list && list.every(x => x === null || typeof x !== 'object') ? list.filter(x => x !== null && x !== '').join(' / ') || '(empty)' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return t.length > 90 ? `${t.slice(0, 88)}…` : t;
  }

  /* ---------------------------------------------- values --------------------------------------------------- */

  /** What an array's elements are called, when every one has its own name in all versions; else null. */
  function keyOf(lists) {
    const all = lists.filter(Array.isArray);
    const usable = f => all.every(l => { const k = l.map(f); return k.every(x => (typeof x === 'string' && x !== '') || typeof x === 'number') && new Set(k).size === k.length; });
    if (all.every(l => l.every(isObj))) for (const n of ['id', 'key', 'code', 'rev']) if (usable(x => x[n])) return x => x[n];
    if (all.every(l => l.every(x => Array.isArray(x) && typeof x[0] === 'string')) && usable(x => x[0])) return Object.assign(x => x[0], { row: true }); // [['FC', 'Fail closed'], …]: a row is one value
    if (all.every(l => l.every(x => typeof x === 'string')) && usable(x => x)) return x => x;
    return null;
  }
  /** Order of the merged elements: the own one, unless only the other side changed it. New ones go behind their neighbour. */
  function order(b, m, t, alive) {
    const inB = new Set(b), inT = new Set(t), common = m.filter(k => inB.has(k) && inT.has(k)), inC = new Set(common), was = b.filter(k => inC.has(k));
    const first = same(common, was) ? t : m, second = first === t ? m : t;
    const list = first.filter(alive), have = new Set(list), behind = new Map(), front = [], tail = [], end = second.length - 1;
    let last = null;
    second.forEach((k, i) => {
      if (have.has(k)) { last = k; return; }
      if (!alive(k)) return;
      have.add(k);
      if (i === end) tail.push(k); else if (last === null) front.push(k); else if (behind.has(last)) behind.get(last).push(k); else behind.set(last, [k]);
    });
    return front.concat(...list.map(k => [k].concat(behind.get(k) || [])), tail);
  }

  /** Three-way merge of a list of texts by their place (diff3): what only one side changed is taken; both: pick(). */
  function mergeLines(b, m, t, pick) {
    const pairs = x => { // longest common subsequence with b: index in b -> index in x
      const n = b.length, k = x.length, len = Array.from({ length: n + 1 }, () => new Array(k + 1).fill(0)), at = new Map();
      for (let i = n - 1; i >= 0; i--) for (let j = k - 1; j >= 0; j--) len[i][j] = b[i] === x[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
      for (let i = 0, j = 0; i < n && j < k;) if (b[i] === x[j]) at.set(i++, j++); else if (len[i + 1][j] >= len[i][j + 1]) i++; else j++;
      return at;
    };
    const inM = pairs(m), inT = pairs(t), out = [];
    let i = 0, j = 0, k = 0;
    for (let n = 0; n <= b.length; n++) {
      if (n < b.length && !(inM.has(n) && inT.has(n))) continue;
      const J = n < b.length ? inM.get(n) : m.length, K = n < b.length ? inT.get(n) : t.length;
      const [x, y, z] = [b.slice(i, n), m.slice(j, J), t.slice(k, K)];
      if (x.length && x.length === y.length && x.length === z.length) x.forEach((l, q) => out.push(...pick([l], [y[q]], [z[q]], i + q))); // lines below each other
      else if (x.length || !y.length || !z.length || same(y, z)) out.push(...pick(x, y, z, i)); else out.push(...z, ...y); // both only added: keep both
      if (n < b.length) out.push(b[n]);
      i = n + 1; j = J + 1; k = K + 1;
    }
    return out;
  }
  function mergeValue(b, m, t, path, ctx) {
    if (same(m, t) || same(b, t)) return m;
    if (same(b, m)) return t;
    const key = path[path.length - 1];
    const one = (x, y, z, p, what = '') => (same(y, z) || same(x, z) ? y : same(x, y) ? z : ask(x, y, z, p, ctx, fieldName(path) + what, v => show(v, key))); // a value that is not taken apart
    if (!GROUPED.has(key) && !WHOLE.has(key)) {
      // one side has none of it (not yet in an earlier step, or not any more): like an empty one, so that its parts are compared
      const none = x => (Array.isArray(x) ? [] : isObj(x) ? {} : undefined);
      if (none(b) && none(m || t) && Array.isArray(b) === Array.isArray(m || t)) { m = m || none(t); t = t || none(m); }
      if (isObj(m) && isObj(t)) {
        const g = INNER[key] || INNER[`${path[path.length - 2]}*`], B = isObj(b) ? b : {};
        return g ? unfold(mergeFields(fold(B, g), fold(m, g), fold(t, g), path, ctx)) : mergeFields(B, m, t, path, ctx);
      }
      if (Array.isArray(m) && Array.isArray(t)) {
        const l = Array.isArray(b) ? b : [], k = SETS.has(key) ? x => JSON.stringify(x) : keyOf([l, m, t]);
        if (LINES.has(key) && Array.isArray(b)) return mergeLines(b, m, t, (x, y, z, i) => { const v = one(x, y, z, path.concat(str(i))); return Array.isArray(v) ? v : ['\u0000']; });
        if (k) return mergeList(l, m, t, k, path, ctx, (x, y, z, p) => (k.row || (ROWS.has(key) && !x) ? one(x, y, z, p, ` ${p[p.length - 1]}`) : mergeValue(x, y, z, p, ctx)));
      }
    }
    if (key === 'lineNo') { // 25-GL-102-S1: one changed the size, the other the class
      const [x, y, z] = [b, m, t].map(v => str(v).split('-'));
      if (x.length > 1 && x.length === y.length && x.length === z.length && x.every((p, i) => y[i] === z[i] || p === y[i] || p === z[i])) return x.map((p, i) => (p === y[i] ? z[i] : y[i])).join('-');
    }
    if (QUIET.has(key) || (key === 'sheetNo' && [m, t].every(x => AUTO_SHEETNO.test(str(x))))) return ctx.open ? b : m;
    return one(b, m, t, path);
  }
  function ask(b, m, t, path, ctx, field, text) {
    const id = path.join('/');
    if (ctx.open) { // it keeps its name, so that both sides still find it
      const x = b || m || t;
      return Array.isArray(x) && typeof x[0] === 'string' && !LINES.has(path[path.length - 2]) ? [x[0], { $open: 1 }] : Object.assign({ $open: 1 }, isObj(x) ? Object.fromEntries(['id', 'key', 'code', 'rev'].filter(k => k in x).map(k => [k, x[k]])) : {});
    }
    // nobody has chosen: a deletion does not win over a change
    const pick = ctx.choose(id, m, t) || (m === NONE ? 'theirs' : 'mine');
    ctx.conflicts.push({ key: id, sheet: ctx.sheet || '', item: ctx.item || '', field, base: text(b), mine: text(m), theirs: text(t), pick, value: m });
    return isObj(pick) ? pick.value : pick === 'theirs' ? t : m;
  }
  function mergeFields(b, m, t, path, ctx) {
    const out = {};
    for (const k of new Set(Object.keys(m).concat(Object.keys(t)))) {
      const v = mergeValue(b[k], m[k], t[k], path.concat(k), ctx);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  function mergeList(b, m, t, key, path, ctx, one) {
    const B = new Map(b.map(x => [key(x), x])), M = new Map(m.map(x => [key(x), x])), T = new Map(t.map(x => [key(x), x])), out = new Map();
    for (const k of new Set([...M.keys(), ...T.keys()])) {
      const v = one(B.get(k), M.get(k), T.get(k), path.concat(str(k)));
      if (v !== undefined) out.set(k, v);
    }
    return order([...B.keys()], [...M.keys()], [...T.keys()], k => out.has(k)).map(k => out.get(k));
  }

  /* ---------------------------------------------- items ---------------------------------------------------- */

  function fold(it, groups = GROUPS) {
    if (!it) return it;
    const out = Object.assign({}, it);
    for (const g in groups) {
      const v = {};
      for (const k of groups[g]) if (k in out) { v[k] = out[k]; delete out[k]; }
      if (Object.keys(v).length) out[g] = v;
    }
    return out;
  }
  function unfold(it) {
    const out = {};
    for (const k in it) if (GROUPED.has(k)) Object.assign(out, it[k]); else out[k] = it[k];
    return out;
  }
  /** Items that one side has moved or turned (lines: re-routed), and 'item port' where only that connection has another place now. */
  function shifted(old, items) {
    const was = new Map(old.map(i => [i.id, i])), out = new Set(), S = PID.Symbols;
    const places = i => new Map(S.portsWorld(i, S.get(i.symbol) || S.missing(i.symbol)).map(p => [p.id, `${p.x} ${p.y} ${p.dir}`]));
    for (const i of items) {
      const o = was.get(i.id);
      if (!o || o === i) continue;
      if (i.type === 'pipe' ? !same(o.points, i.points) : GROUPS.$pos.some(k => o[k] !== i[k])) out.add(i.id);
      else if (i.type === 'component' && !same(o.nozzles, i.nozzles)) { const p = places(o); for (const [k, at] of places(i)) if (p.get(k) !== at) out.add(`${i.id} ${k}`); }
    }
    return out;
  }
  const hasMoved = (set, end) => set.has(end.item) || set.has(`${end.item} ${end.port}`);
  /** x without what has changed by itself since b: the route of a line that has followed what it hangs on, an end that hangs on
   *  nothing any more or on another piece of the line it branches off, the text of a linked connector, a link whose other end is gone.
   *  moved = ids of what was moved, has(id): is it still there? */
  function byHand(b, x, moved, has) {
    if (x.type === 'pipe') {
      const y = Object.assign({}, x);
      for (const e of ['from', 'to']) {
        if (!b[e]) continue;
        if (hasMoved(moved, b[e])) y.points = b.points;
        if (x[e] ? b[e].port === 'tee' && x[e].port === 'tee' : !has(b[e].item)) y[e] = b[e];
      }
      return y;
    }
    if (!x.props || !b.props || !(x.props.linkSheet || b.props.linkSheet)) return x;
    const props = Object.assign({}, x.props);
    for (const k of ['ref', 'dwg'].concat(x.props.linkSheet ? [] : ['linkSheet', 'linkItem'])) if (k in b.props) props[k] = b.props[k]; else delete props[k];
    return Object.assign({}, x, { props });
  }
  const CHANGED = 'Deleted or changed', USED = 'Deleted, but a new line is connected to it';
  /** What one side has deleted: after this an item of the base is in both versions or in none. When the other side has worked on it,
   *  it is a question, and when it stays it gets its lines back. A component that was taken out of a line takes the second piece of
   *  the line with it, so both are one question. moved = [ids that M has moved, ids that T has moved]. -> places for PID.MergeLines.settle. */
  function deletions(B, M, T, path, ctx, moved) {
    const LN = PID.MergeLines, sides = [M, T], spots = [], old = new Set(B.at.keys()), key = id => path.concat(id).join('/');
    if (sides.every(V => B.ids.every(id => V.at.has(id)))) return spots;
    const first = sides.map(V => new Map(V.at)); // as they were
    sides.forEach(V => LN.straight(V, B));
    const pieces = sides.map(V => { const s = new Set(); for (const [id, b] of B.at) { const x = V.at.get(id); if (b.type === 'pipe' && b.points && x && x !== b) LN.chain(V, B, id).forEach(c => s.add(c.piece)); } return s; });
    const changed = (i, id) => sides[i].turned.has(id) || !same(B.at.get(id), byHand(B.at.get(id), sides[i].at.get(id), moved[i], x => sides[i].at.has(x)));
    const used = (i, id) => { // a line that was drawn since, or one more at the same nozzle
      const h = LN.hang(sides[i], id), n = (l, p) => l.filter(x => x.port === p).length, was = h.length ? LN.hang(B, id) : [];
      return h.some(x => (!old.has(x.p.id) && !pieces[i].has(x.p.id)) || n(h, x.port) > n(was, x.port));
    };
    const question = (i, id, field) => { // side i has deleted it
      const b = B.at.get(id), o = first[1 - i].get(id);
      ctx.item = itemName(o);
      return ask(b, i ? o : NONE, i ? NONE : o, path.concat(id), ctx, field, x => (x === NONE ? 'Deleted' : field === USED ? 'Kept' : 'Kept, with changes'));
    };
    /** It stays: r = what was chosen. */
    const keep = (i, id, r) => {
      const S = sides[i];
      if (ctx.open) for (const V of [B, M, T]) V.at.set(id, r); else if (r !== first[1 - i].get(id)) S.at.set(id, r); // r = it as it is in another step
    };
    const drop = (V, id) => { if (V !== B && LN.pair(V, id) && !LN.pair(B, id)) LN.join(V, id); if (V !== B && B.at.get(id).type === 'pipe' && B.at.get(id).points && V.at.get(id).points) LN.chain(V, B, id).forEach(c => V.at.delete(c.piece)); };

    for (const i of [0, 1]) for (const id of B.ids.slice()) { // taken out of a line, which was joined
      const [S, O] = [sides[i], sides[1 - i]], now = B.at.has(id) && LN.joined(S, B, id);
      if (!now) continue;
      const [x, y] = LN.pair(B, id).map(h => h.p.id);
      if (!O.at.has(id)) { if (!O.at.has(y)) LN.join(B, id); continue; } // both have done it
      const hand = changed(1 - i, id), use = used(1 - i, id), at = hand || use || !LN.onlySecond(O, B, id) ? id : y, was = i === 1 && [id, y].find(k => ctx.kept.has(key(k)) && O.at.has(k));
      const r = was ? O.at.get(was) : hand || use || at === y ? question(i, at, use && !hand ? USED : CHANGED) : NONE;
      if (r !== NONE) {
        spots.push(LN.unjoin(S, B, id, now));
        LN.relink(S, B, id);
        if (!was) keep(i, at, r);
        continue;
      }
      LN.join(B, id);
      LN.takeOut(O, id, B.at.get(x), y);
    }
    for (const i of [0, 1]) for (const id of B.ids.slice()) {
      const [S, O] = [sides[i], sides[1 - i]];
      if (S.at.has(id) || !B.at.has(id) || !O.at.has(id)) continue;
      const hand = changed(1 - i, id), was = i === 1 && ctx.kept.has(key(id));
      const r = was ? O.at.get(id) : hand || used(1 - i, id) ? question(i, id, hand ? CHANGED : USED) : NONE;
      if (r === NONE) { drop(O, id); O.at.delete(id); B.at.delete(id); continue; } // nobody has worked on it, or it was chosen: it goes
      LN.restore(S, B, B.at.get(id));
      LN.relink(S, B, id);
      if (!was) keep(i, id, r);
    }
    return spots;
  }
  function mergeItem(b, m, t, path, ctx) {
    if (same(m, t) || same(b, t)) return m;
    if (same(b, m)) return t;
    ctx.item = itemName(m || t || b);
    if (b) [m, t] = [m, t].map(x => (x.props && x.props.linkSheet ? byHand(b, x, new Set(), () => true) : x)); // the text of a linked connector is computed
    const B = fold(b) || {}, M = Object.assign({}, fold(m)), T = Object.assign({}, fold(t));
    // what one end hangs on was changed here and where the line runs there: both
    if (M.$route && T.$route && B.$route) {
      const [rb, rm, rt] = [B.$route, M.$route, T.$route], one = k => (same(rm[k], rt[k]) || same(rb[k], rt[k]) ? { v: rm[k] } : same(rb[k], rm[k]) ? { v: rt[k] } : null);
      const from = one('from'), to = one('to'), points = same(rb.points, rm.points) ? rt.points : same(rb.points, rt.points) ? rm.points : null;
      if (from && to && points) M.$route = T.$route = { points, from: from.v, to: to.v };
    }
    // the route has changed because what the line hangs on was moved: its ends follow (heal), so there is nothing to ask, and a
    // route that the other side has drawn by hand stays. Two drawn by hand are a question.
    if (M.$route && T.$route && B.$route && ![M, T].some(x => same(x.$route, B.$route))) {
      const by = (x, set) => same(x.$route.from, B.$route.from) && same(x.$route.to, B.$route.to) && ['from', 'to'].some(e => B.$route[e] && hasMoved(set, B.$route[e])), [bm, bt] = [by(M, ctx.shiftM), by(T, ctx.shiftT)];
      if (bm || bt) { const keep = bm && bt ? (JSON.stringify(M.$route) < JSON.stringify(T.$route) ? M : T) : bm ? T : M; M.$route = T.$route = keep.$route; }
    }
    const inst = M.props && M.props.fn !== undefined && T.props;
    if (inst) T.tag = B.tag = M.tag; // the tag of an instrument is made of its letters and loop number
    const out = unfold(mergeFields(B, M, T, path, ctx));
    if (inst && !ctx.open) out.tag = PID.Model.instrumentTag(out.props.fn, out.props.loop) || out.tag;
    return out;
  }

  const nearest = (points, at) => PID.MergeLines.nearest(points, at);
  const isLine = p => p.type === 'pipe' && Array.isArray(p.points) && p.points.length > 1; // not one whose route is still open (common)
  /** Lines whose end is not where the connected nozzle is: Map of pipe id + end -> [x, y] where it should be. */
  function loose(items, defs = {}) {
    const byId = new Map(items.map(i => [i.id, i])), out = new Map();
    for (const p of items) {
      if (!isLine(p)) continue;
      for (const end of ['from', 'to']) {
        const c = p[end] && byId.get(p[end].item), at = p.points[end === 'from' ? 0 : p.points.length - 1];
        if (!p[end]) continue;
        if (!c) { out.set(`${p.id} ${end}`, null); continue; }
        if (c.type === 'pipe') { const q = isLine(c) ? nearest(c.points, at) : { d: 0 }; if (q.d > 0.6) out.set(`${p.id} ${end}`, [q.x, q.y]); continue; }
        if (c.type !== 'component') continue;
        const def = defs[c.symbol] || PID.Symbols.get(c.symbol), port = def && PID.Symbols.portsWorld(c, def).find(q => q.id === p[end].port);
        if (def && !port) out.set(`${p.id} ${end}`, null);
        if (port && Math.hypot(port.x - at[0], port.y - at[1]) > 0.6) out.set(`${p.id} ${end}`, [port.x, port.y]);
      }
    }
    return out;
  }
  /** A nozzle or header connection that one side has removed and the other one has led a line to: it stays. before = loose() of both. */
  function keepNozzles(items, versions, before, defs) {
    const S = PID.Symbols, byId = new Map(items.map(i => [i.id, i])), has = (c, port) => S.portsWorld(c, defs[c.symbol] || S.get(c.symbol) || S.missing(c.symbol)).some(q => q.id === port);
    for (const p of items) if (isLine(p)) for (const end of ['from', 'to']) {
      const at = p[end], c = at && byId.get(at.item);
      if (!c || c.type !== 'component' || before.some(l => l.has(`${p.id} ${end}`)) || has(c, at.port)) continue;
      const was = versions.map(v => v.find(i => i.id === c.id)).find(x => x && x.nozzles && has(x, at.port)), n = was && was.nozzles.find(q => q.id === at.port || S.headerConns(q).some(b => b.id === at.port));
      if (!n) continue;
      const list = (c.nozzles || []).slice(), i = list.findIndex(q => (q.port || q.id) === (n.port || n.id));
      if (i < 0) list.push(n); else list[i] = n;
      byId.set(c.id, Object.assign({}, c, { nozzles: list }));
    }
    return items.map(i => byId.get(i.id));
  }
  /** One end of a line at another place, the next piece stays level or upright (js/pipes.js does it better). */
  function pull(points, end, to) {
    let pts = points.map(q => q.slice());
    if (end === 'to') pts.reverse();
    const old = pts[0], next = pts[1], upright = Math.abs(old[0] - next[0]) < 0.01, level = Math.abs(old[1] - next[1]) < 0.01;
    pts[0] = to.slice();
    if (upright || level) {
      if (pts.length > 2) next[upright ? 0 : 1] = to[upright ? 0 : 1];
      else if (Math.abs(to[0] - next[0]) > 0.01 && Math.abs(to[1] - next[1]) > 0.01) pts.splice(1, 0, upright ? [next[0], to[1]] : [to[0], next[1]]);
    }
    pts = pts.filter((q, i) => !i || i === pts.length - 1 || q[0] !== pts[i - 1][0] || q[1] !== pts[i - 1][1]);
    return end === 'to' ? pts.reverse() : pts;
  }
  /** Bring line ends that the merge has pulled off their nozzle back to it, as if what they hang on was moved now. */
  function heal(items, before, defs, turn = 0) {
    const byId = new Map(items.map(i => [i.id, i])), all = new Map(), P = PID.Pipes;
    const d = { get: id => byId.get(id) || null, components: () => items.filter(i => i.type === 'component'), pipes: () => Array.from(byId.values()).filter(isLine), symbolDef: c => defs[c.symbol] || PID.Symbols.get(c.symbol) || PID.Symbols.missing(c.symbol), settings: { snap: true, gridSize: 10 } }; // the same grid on every computer
    let n = 0;
    for (const [k, to] of loose(items, defs)) if (!before.some(l => l.has(k))) { const [id, end] = k.split(' '); all.set(id, Object.assign(all.get(id) || {}, { [end]: to })); } // not what was like that before
    for (const [id, ends] of all) {
      const p = Object.assign({}, byId.get(id)), moved = [];
      for (const end of ['from', 'to']) {
        if (!(end in ends)) continue;
        const to = ends[end], at = p.points[end === 'from' ? 0 : p.points.length - 1];
        n++;
        if (!to || p[end].port === 'tee') { // the line it branches off was cut, joined or deleted: the piece that is there now
          const was = byId.get(p[end].item), host = p[end].port === 'tee' && items.find(q => isLine(byId.get(q.id)) && q.id !== id && (!was || q.lineType === was.lineType) && nearest(byId.get(q.id).points, at).d <= 0.6);
          if (host || !to) p[end] = host ? { item: host.id, port: 'tee' } : null; else p.points = (P && P.followTee && P.followTee(d, p, p.points, end === 'to' ? 1 : 0)) || pull(p.points, end, to);
        } else moved.push(end);
      }
      if (moved.length && P && P.follow) { const l = P.follow(d, p, p.points, moved.includes('from'), moved.includes('to')); if (l.length > 1) p.points = l; } else for (const end of moved) p.points = pull(p.points, end, ends[end]); // two valves that touch each other: as it was
      byId.set(id, p);
    }
    const out = items.map(i => byId.get(i.id));
    if (n && turn < 3) { const r = heal(out, before, defs, turn + 1); return { items: r.items, n: n + r.n }; } // branches on branches
    return { items: out, n };
  }

  /* ---------------------------------------------- sheets --------------------------------------------------- */

  const isMulti = j => isObj(j.sheets) && Array.isArray(j.sheets.list);
  /** All sheets of a drawing, the open one included: [{id, name, …, sheet, items}]. */
  function pages(j) {
    if (!isMulti(j)) return [{ id: '', name: 'Sheet 1', sheet: j.sheet || {}, items: j.items || [] }];
    return j.sheets.list.map(e => Object.assign({}, e, e.id === j.sheets.active ? { sheet: j.sheet, items: j.items } : { sheet: e.sheet || {}, items: e.items || [] }));
  }
  /** Do two pages show the same sheet? Item ids are random, so half of them in common is proof enough. */
  function akin(p, q) {
    const ids = new Set(p.items.map(i => i.id)), n = q.items.filter(i => ids.has(i.id)).length;
    return n > 0 && n * 2 >= Math.min(p.items.length, q.items.length);
  }
  /** Give the same sheet the same id everywhere: a drawing gets sheet ids only with its second sheet, on every computer its
   *  own ones. The smallest one wins, so that all end with the same. */
  function alignPages(B, M, T) {
    const sets = [B, M, T], own = X => X.filter(p => !sets.every(Y => Y.some(q => q.id === p.id && p.id)));
    const rename = (X, was, id) => { for (const p of X) { if (p.id === was) p.id = id; if (was) p.items = p.items.map(i => (i.props && i.props.linkSheet === was ? Object.assign({}, i, { props: Object.assign({}, i.props, { linkSheet: id }) }) : i)); } };
    for (const X of sets) for (const p of own(X)) {
      const only = Y => Y.length === 1 && !Y[0].id, all = sets.map(Y => (Y === X ? p : Y.find(q => q.id === p.id && p.id) || own(Y).find(q => akin(p, q)) ||
        ((only(Y) && X[0] === p) || (only(X) && !p.items.length) ? Y[0] : null)));
      const ids = Array.from(new Set(all.filter(Boolean).map(q => q.id))).sort(), id = ids.find(Boolean);
      if (ids.length > 1 && id) all.forEach((q, i) => { if (q && q.id !== id) rename(sets[i], q.id, id); });
    }
  }

  /** Let the pages of two versions share the items that are equal, so that they are compared only once. */
  function share(p, q) {
    if (!p || !q) return;
    const was = new Map(p.items.map(i => [i.id, i]));
    q.items = q.items.map(i => { const o = was.get(i.id); return o && o !== i && same(o, i) ? o : i; });
  }

  function count(from, to) {
    const n = { added: 0, removed: 0, changed: 0, other: 0 }, P = new Map(from.pages.map(p => [p.id, p]));
    for (const p of to.pages) {
      const old = P.get(p.id), was = new Map((old ? old.items : []).map(i => [i.id, i]));
      P.delete(p.id);
      if (!old || !same(old.sheet, p.sheet) || old.name !== p.name) n.other++;
      for (const i of p.items) { const o = was.get(i.id); if (!o) n.added++; else if (!same(o, i)) n.changed++; was.delete(i.id); }
      n.removed += was.size;
    }
    for (const p of P.values()) { n.other++; n.removed += p.items.length; }
    if (!same(from.rest, to.rest)) n.other++;
    n.total = n.added + n.removed + n.changed + n.other;
    return n;
  }

  const up = v => str(v).trim().toUpperCase(), itemsOf = X => [].concat(...X.pages.map(p => p.items || [])), dwgOf = p => up(((p.sheet || {}).titleBlock || {}).drawingNo);
  const KINDS = { // what has a number of its own
    'Line number': i => (i.type === 'pipe' ? up(i.lineNo) : ''),
    'Loop number': i => (i.type === 'component' && i.props && i.props.fn !== undefined ? up(i.props.loop) : ''),
    Tag: i => (i.type === 'component' && !(i.props && i.props.fn !== undefined) ? up(i.tag) : ''),
  };
  /** Tags, loops, line and drawing numbers that both sides have given at the same time: [{kind, value, ids: [of M, of T]}]. One that
   *  was there before is not new: a line that a valve has cut in two has its number twice. */
  function twice(B, M, T, R) {
    const out = [], was = new Map(itemsOf(B).map(i => [i.id, i])), here = new Set(itemsOf(R).map(i => i.id));
    const isNew = (X, f) => new Map(itemsOf(X).filter(i => f(i) && f(i) !== f(was.get(i.id) || {})).map(i => [i.id, f(i)]));
    for (const kind in KINDS) {
      const f = KINDS[kind], a = isNew(M, f), b = isNew(T, f), had = new Set(itemsOf(B).map(f));
      for (const v of new Set(a.values())) {
        if (had.has(v)) continue;
        const ids = [[a, b], [b, a]].map(([x, y]) => [...x].filter(([id, w]) => w === v && here.has(id) && y.get(id) !== v).map(e => e[0]));
        if (ids.every(l => l.length)) out.push({ kind, value: v, ids });
      }
    }
    const nos = R.pages.map(dwgOf), old = new Set(B.pages.map(dwgOf));
    for (const v of new Set(nos)) if (v && !old.has(v) && nos.filter(w => w === v).length > 1) out.push({ kind: 'Drawing number', value: v });
    return out;
  }
  /** Which of these notes are still true in a drawing (after undo)? */
  function stillTwice(json, notes) {
    const X = parts(json), at = new Map(itemsOf(X).map(i => [i.id, i])), nos = X.pages.map(dwgOf), seen = new Set();
    return notes.filter(n => {
      const k = `${n.kind} ${n.value}`;
      if (seen.has(k) || !(n.ids ? n.ids.every(l => l.some(id => at.has(id) && KINDS[n.kind](at.get(id)) === n.value)) : nos.filter(w => w === n.value).length > 1)) return false;
      return !!seen.add(k);
    });
  }

  const savedAt = x => +(x && x.updatedAt) || 0, newer = (a, b) => (!a ? b : !b ? a : savedAt(b) > savedAt(a) ? b : a);
  /** What is the drawing's own content: not which sheet is open, the time stamps or the symbol library. */
  function parts(j) {
    const rest = Object.assign({}, j);
    for (const k of ['sheet', 'items', 'sheets', 'meta', 'customSymbols', 'schema']) delete rest[k];
    return { pages: pages(j), rest };
  }

  /** A sheet without what has changed by itself since b: its number, and what byHand() says of its items. */
  function pageByHand(b, x) {
    const tb = q => (q.sheet && q.sheet.titleBlock) || {}, was = new Map(b.items.map(i => [i.id, i])), ids = new Set(x.items.map(i => i.id)), moved = shifted(b.items, x.items);
    return Object.assign({}, x, { items: x.items.map(i => (was.has(i.id) ? byHand(was.get(i.id), i, moved, id => ids.has(id)) : i)) },
      [b, x].every(q => AUTO_SHEETNO.test(str(tb(q).sheetNo))) ? { sheet: Object.assign({}, x.sheet, { titleBlock: Object.assign({}, tb(x), { sheetNo: tb(b).sheetNo }) }) } : null);
  }

  /** Links between the connectors of two sheets are stored at both ends, and after a merge the ends must still agree: a sheet that one
   *  side has deleted and that stays, or two links from one connector. Then their texts (PID.Sheets.linkTexts). */
  function links(list, versions) {
    const book = l => new Map(l.map(p => [p.id, new Map((p.items || []).map(i => [i.id, i]))])), now = book(list), were = versions.map(X => book(X.pages));
    const linkOf = i => (i && i.type === 'component' && i.props && i.props.linkSheet && i.props.linkItem ? { sheet: i.props.linkSheet, item: i.props.linkItem } : null);
    const find = (at, l) => l && at.get(l.sheet) && at.get(l.sheet).get(l.item), set = (l, to) => { const i = find(now, l); now.get(l.sheet).set(l.item, Object.assign({}, i, { props: Object.assign({}, i.props, { linkSheet: to.sheet, linkItem: to.item }) })); };
    const none = { sheet: '', item: '' };
    let n = 0;
    for (const [sheet, all] of now) for (const item of Array.from(all.keys())) {
      const me = { sheet, item }, l = linkOf(all.get(item)), other = l && find(now, l);
      if (!l || (other && same(linkOf(other), me))) continue;
      if (!now.has(l.sheet)) { set(me, none); n++; continue; } // as when a sheet is deleted (js/sheets.js)
      if (!other || !were.some(X => same(linkOf(find(X, me)), l) && same(linkOf(find(X, l)), me))) continue; // it was like that before
      const lost = !linkOf(other) && were.some(X => find(X, l) && !find(X, me)); // the other end was only let go because this one was deleted there
      if (lost) set(l, me); else set(me, none);
      n++;
    }
    const put = () => { for (const p of list) if (p.items) p.items = p.items.map(i => now.get(p.id).get(i.id)); };
    if (n) put();
    if (!PID.Sheets || !PID.Sheets.linkTexts || list.length < 2 || !list.every(p => p.items)) return;
    for (let turn = 0; turn < 3; turn++) {
      const texts = PID.Sheets.linkTexts(list);
      if (!texts.length) break;
      for (const x of texts) now.get(x.sh.id).set(x.it.id, Object.assign({}, x.it, { props: Object.assign({}, x.it.props, x.patch) }));
      put();
    }
  }

  function combine(base, mine, theirs, ctx) {
    const B = parts(base), M = parts(mine), T = parts(theirs);
    const wanted = M.pages.find(p => p.id === (ctx.at || (isMulti(mine) ? mine.sheets.active : ''))) || M.pages[0], place = M.pages.indexOf(wanted);
    Object.assign(ctx, { conflicts: [], sheet: '', item: '' });
    alignPages(B.pages, M.pages, T.pages); // may give the pages other ids
    const all = [B, M, T].map(x => x.pages), many = new Set([].concat(...all).map(p => p.id)).size > 1;
    let healed = 0;
    const lib = [base, mine, theirs].map(j => j.customSymbols || {}), symbols = {};
    for (const id of new Set([...Object.keys(lib[1]), ...Object.keys(lib[2])])) {
      const [b, m, t] = lib.map(l => l[id]), old = x => !x || (b && savedAt(x) === savedAt(b));
      ctx.item = str((m || t).name || id);
      symbols[id] = ctx.open || same(m, t) || old(m) || old(t) ? newer(m, t) : ask(b, m, t, ['customSymbols', id], ctx, 'Own symbol', x => (x ? `${str(x.name)}, saved ${new Date(savedAt(x)).toLocaleString()}` : '(none)'));
    }
    const list = mergeList(B.pages, M.pages, T.pages, p => p.id, ['sheets'], ctx, (b, m, t, path) => {
      share(b, m); share(b, t); share(m, t);
      if (m && !t && ctx.kept.has(path.join('/'))) return m;
      if (same(m, t) || same(b, t)) return m;
      if (same(b, m) && !(ctx.kept.size && t)) return t;
      ctx.sheet = many ? str((m || t || b).name) : ''; ctx.item = '';
      if (b && (!m || !t) && same(b, pageByHand(b, m || t))) return NONE; // nobody has worked on it: it goes
      if (!m || !t) return ask(b, m, t, path, ctx, 'Sheet deleted or changed', x => (x === NONE ? 'Deleted' : 'Kept, with changes'));
      const b2 = b || { sheet: {}, items: [] }, strip = p => { const o = Object.assign({}, p); delete o.items; return o; };
      const out = mergeFields(strip(b2), strip(m), strip(t), path, ctx), LN = PID.MergeLines, at = path.concat('items');
      const V = [[b2, base], [m, mine], [t, theirs]].map(([p, j]) => LN.book(p.items, j.customSymbols)), moved = [m, t].map(p => shifted(b2.items, p.items));
      const spots = deletions(...V, at, ctx, moved);
      LN.straight(V[1], V[0]); LN.straight(V[2], V[0]);
      spots.push(...LN.replay(...V, moved));
      [ctx.shiftM, ctx.shiftT] = moved;
      const items = mergeList(...V.map(LN.items), i => i.id, at, ctx, (x, y, z, p) => mergeItem(x, y, z, p, ctx));
      const before = [loose(m.items, mine.customSymbols), loose(t.items, theirs.customSymbols)];
      const h = heal(keepNozzles(LN.settle(items, spots, V.slice(1)), [m.items, t.items], before, symbols), before, symbols);
      healed += h.n;
      return Object.assign(out, { items: h.items });
    });
    if (!list.length) list.push(...T.pages); // each side has deleted what the other has left: a drawing has one sheet at least
    links(list, [M, T]);
    ctx.sheet = ''; ctx.item = '';
    const doc = Object.assign(mergeFields(B.rest, M.rest, T.rest, [''], ctx), { schema: mine.schema, meta: mine.meta, customSymbols: {} });
    const used = new Set([].concat(...list.map(p => p.items || [])).map(i => i.symbol));
    for (const id in symbols) if (used.has(id)) doc.customSymbols[id] = symbols[id];
    const stays = list.find(p => p.id === wanted.id), open = stays || list[Math.min(place, list.length - 1)];
    const ids = l => l.map(p => p.id); // sheets were added, deleted or moved: "2 OF 3" is computed again, as in js/sheets.js
    if ([M, T].some(X => !same(ids(X.pages), ids(B.pages)))) list.forEach((p, i) => { const tb = p.sheet && p.sheet.titleBlock; if (tb && (!str(tb.sheetNo).trim() || AUTO_SHEETNO.test(tb.sheetNo))) p.sheet = Object.assign({}, p.sheet, { titleBlock: Object.assign({}, tb, { sheetNo: `${i + 1} OF ${list.length}` }) }); });
    doc.sheet = open.sheet || {}; doc.items = open.items || [];
    if (isMulti(mine) || isMulti(theirs)) doc.sheets = { v: 1, active: open.id, list: list.map(p => Object.assign({}, p, p === open ? { sheet: null, items: null } : {})) };
    if (ctx.open) return PID.clone(doc);
    const out = clean(PID.clone(doc)); // tags of closed sheets, ends that hang on nothing
    return { doc: out, conflicts: ctx.conflicts, notes: twice(B, M, T, parts(out)), mine: count(B, M), theirs: count(M, parts(out)), healed, sheetGone: !stays };
  }
  const merge = (base, mine, theirs, choose, sheet) => combine(base, mine, theirs, { at: sheet, kept: (choose && choose.kept) || new Set(), choose: typeof choose === 'function' ? choose : k => (choose || {})[k] });
  const common = (base, a, b) => combine(base, a, b, { open: true, kept: new Set() });

  /** Same content? Which sheet is open, time stamps and older copies of library symbols do not count. */
  function equal(a, b) {
    const A = parts(a), B = parts(b);
    if (!same(A.rest, B.rest) || A.pages.length !== B.pages.length || !A.pages.every((p, i) => same(Object.assign({}, p, { id: '' }), Object.assign({}, B.pages[i], { id: '' })))) return false;
    const ca = a.customSymbols || {}, cb = b.customSymbols || {};
    return same(Object.keys(ca).sort(), Object.keys(cb).sort()) && Object.keys(ca).every(k => savedAt(ca[k]) === savedAt(cb[k]));
  }

  /** A drawing in the form the comparison needs: a closed sheet is stored as it was last saved, without the defaults that
   *  opening it adds, and opening a sheet must not count as a change. */
  function clean(json) {
    const out = PID.Model.migrate(json);
    if (isMulti(out)) for (const e of out.sheets.list) {
      if (e.id === out.sheets.active) continue;
      const p = PID.Model.migrate({ schema: out.schema, sheet: e.sheet, items: e.items, settings: out.settings, customSymbols: out.customSymbols });
      e.sheet = p.sheet; e.items = p.items;
    }
    return out;
  }

  /** The same drawing with another sheet open. Without its id it is the first one: which one somebody has open is not part of a
   *  shared state. */
  function flat(json, id) {
    if (!isMulti(json) || !json.sheets.list.length) return json;
    const list = pages(json), at = list.find(p => id && p.id === id) || list[0];
    if (at.id === json.sheets.active) return json;
    return Object.assign({}, json, { sheet: at.sheet, items: at.items, sheets: Object.assign({}, json.sheets, { active: at.id, list: list.map(p => (p === at ? Object.assign({}, p, { sheet: null, items: null }) : p)) }) });
  }

  /** "2 added, 1 changed" */
  function summary(n) {
    const t = [[n.added, 'added'], [n.changed, 'changed'], [n.removed, 'removed']].filter(x => x[0]).map(x => x.join(' ')).join(', ');
    return t ? `${t}${n.other ? ', and sheet data' : ''}` : n.other ? 'sheet data changed' : 'nothing changed';
  }

  PID.MergeLib = { merge, common, equal, same, clean, flat, pages, stillTwice, summary };
})(window.PID);
