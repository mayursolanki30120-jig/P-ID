/* P&ID Designer — share.js: PID.Share (one project on several computers; ROADMAP F6, ARCHITECTURE §17.11)
 * Every project file says which state of the drawing it holds and what that state contains (share-lib.js). When a file comes
 * back changed, the newest state that both sides contain is the base of a three-way merge (merge-lib.js). Used by filelink.js
 * (a file in a shared folder) and by File ▸ Import ▸ Changes from a copy (a file sent by e-mail or carried on a stick).
 * In a project file:  project.shareId (the same in all copies of a project), sync {v, id, seen, by, at} before the drawing;
 * after it the saved versions (in a linked file each as the difference from its neighbour), gone (keys of deleted versions)
 * and past (the states before this one).
 * In this browser:    project record .share {id, seen, file, gone}, stored in one step with the drawing;
 *                     Store meta 'share.<project id>' = the states written or read here (ShareLib memory), for all tabs.
 * Two tabs of one browser with the same project meet in the file, too, like two computers.
 */
(function (PID) {
  'use strict';

  const L = PID.MergeLib, S = PID.ShareLib, UI = PID.UI;
  const el = (...a) => UI.el(...a);
  const KEY = id => `share.${id}`, NAME = 'pid.userName', V = 1;
  const MAX_VERSIONS = 40, MAX_VERSION_CHARS = 6e6, MAX_GONE = 300, SAME_PERSON = 10 * 60 * 1000;
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const doc = () => PID.app && PID.app.doc;
  const strings = (v, max) => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.length < 80).slice(0, max) : []);

  /** The open project in this tab. seen (what its drawing contains) changes only in the same moment as the drawing, and both
   *  are stored together: a crash cannot leave one ahead of the other. s, n = session and number of the next state; file = the
   *  states the linked file may hold, the one it held last time first; last = the state in it; cache = the drawing in its pure
   *  form; vs = the packed versions. */
  const me = { pid: '' };
  function open(rec) {
    const r = isObj(rec && rec.share) ? rec.share : {};
    Object.assign(me, { pid: (rec && rec.id) || '', id: typeof r.id === 'string' ? r.id : '', seen: S.readSeen(r.seen), file: strings(r.file, 4), gone: strings(r.gone, MAX_GONE), s: '', n: 0, last: null, cache: null, lean: null, vs: null, vn: 0, pairs: new Map() });
  }
  /** To be stored with the drawing of project `pid`; null when it was never shared. */
  const record = pid => (me.id && me.pid === pid ? { id: me.id, seen: me.seen, file: me.file, gone: me.gone } : null);
  const seen = pid => (me.id && me.pid === pid ? me.seen : undefined);

  function userName(v) {
    try { if (v !== undefined) localStorage.setItem(NAME, String(v).trim().slice(0, 60)); return localStorage.getItem(NAME) || ''; } catch (e) { return ''; }
  }
  /** Names of sessions begin with the time: which ones are the oldest is then the same on every computer (ShareLib.readSeen). */
  const session = () => `s${Date.now().toString(36)}${Array.from(crypto.getRandomValues(new Uint8Array(6)), b => (b % 36).toString(36)).join('')}`;

  /* ---------------------------------------------- the drawing as a state ---------------------------------- */

  /** A drawing without what is not its content (the open sheet, time stamps), and with the name of the project. */
  function pure(json, project) {
    const out = Object.assign({}, L.flat(L.clean(json)));
    delete out.meta;
    out.$project = { name: String((project && project.name) || 'Untitled project'), description: String((project && project.description) || '') };
    return out;
  }
  function mine() {
    const d = doc(), p = PID.app.project, key = `${d.rev}|${p.name}|${p.description}`;
    if (!me.cache || me.cache.d !== d || me.cache.key !== key) me.cache = { d, key, json: pure(d.toJSON(), p) };
    return me.cache.json;
  }

  /* ---------------------------------------------- memory of states ---------------------------------------- */

  let queue = Promise.resolve();
  const alone = (pid, fn) => (navigator.locks && navigator.locks.request ? navigator.locks.request(`pid-share-${pid}`, fn) : (queue = queue.then(fn, fn)));
  const remember = (pid, states) => alone(pid, async () => {
    const got = await PID.Store.getMeta(KEY(pid)), old = Array.isArray(got) ? got : [], next = S.remember(old, states, PID.Store.backend === 'indexeddb' ? undefined : 3e5);
    if (next !== old) await PID.Store.setMeta(KEY(pid), next);
    return next;
  });

  /** Which project a file belongs to. One that was written before files said so is told by its drawing. */
  const idOf = f => f.shareId || `share_${f.id.slice(0, -2)}`;
  /** Local project that belongs to a file, when there is one. */
  async function projectOf(data) {
    const f = read(data);
    if (f.error || f.newer) return null;
    if (me.id === idOf(f)) return PID.app.project;
    return (await PID.Store.listProjects()).find(p => p.share && p.share.id === idOf(f)) || null;
  }

  /* ---------------------------------------------- writing a file ------------------------------------------ */

  /**
   * payload = a project file that is about to be written: {project, doc}, both as they are at this moment (what is done before
   * the first wait belongs together). share = the share data of a project that is not the open one. Adds the state, remembers it
   * and stores that the project contains it, all before the file can get anywhere. linked = it goes to the linked file.
   * A tab that has the project open learns of it through `out` in the stored share data (init).
   */
  async function stamp(pid, payload, { share, linked } = {}) {
    const here = pid === me.pid, own = here ? me : { id: (share && share.id) || '', seen: S.readSeen(share && share.seen), s: '', n: 0 };
    if (!own.id) own.id = PID.uid('share');
    if (!own.s) own.s = session();
    const id = `${own.s}.${++own.n}`, before = own.seen, json = pure(payload.doc, payload.project), at = new Date().toISOString();
    own.seen = S.plus(before, id);
    if (linked) me.file = me.file.slice(0, 1).concat(me.file.slice(1).slice(-2), id); // when something goes wrong it may hold the one before or any of the last attempts
    payload.project = Object.assign({}, payload.project, { shareId: own.id });
    payload.sync = { v: V, id, seen: before, by: userName(), at };
    const memory = await remember(pid, [{ id, seen: before, doc: json }]);
    if (here && me.pid === pid) await PID.Store.updateProject(pid, { doc: doc().toJSON(), share: record(pid) });
    else if (!here) await PID.Store.updateProject(pid, { share: { id: own.id, seen: own.seen, file: linked ? [id] : strings(share && share.file, 4), gone: strings(share && share.gone, MAX_GONE), out: id } });
    if (memory[0] && memory[0].id === id) payload.past = S.tail(memory, 2e5);
    return { id, seen: before, doc: json, shareId: own.id, by: payload.sync.by, at, versions: new Map() };
  }
  /** The linked file holds this state now. */
  function written(state) { me.file = [state.id]; me.last = state; }
  /** From now on the project is saved to another file: nothing is known about what is in it. */
  function linked() { me.last = null; }
  /** Is the stored drawing of a project the one that was last written to its file? */
  async function inFile(pid) {
    const rec = await PID.Store.getProject(pid), ids = strings(rec && rec.share && rec.share.file, 4), memory = await PID.Store.getMeta(KEY(pid));
    let ok = false;
    S.walk(Array.isArray(memory) ? memory : [], s => { if (!ids.includes(s.id)) return true; ok = L.equal(s.doc, pure(rec.doc, rec)); return false; });
    return ok;
  }
  /** The open project has nothing to do any more with the other copies of it. */
  function separate() {
    Object.assign(me, { id: PID.uid('share'), seen: {}, file: [], gone: [], last: null });
    return PID.Store.updateProject(me.pid, { doc: doc().toJSON(), share: record(me.pid) });
  }
  /** Is there anything here that the linked file does not have? What the file has more is no reason to write: a computer
   *  that cannot store one of the versions would do that for ever. */
  const outdated = () => !me.last || !me.last.shareId || S.outdated({ doc: mine(), seen: me.seen }, me.last) ||
    (!!me.vs && me.vs.list.some(v => !(me.last.versions.get(v.key) >= v.edited))) || me.gone.some(k => me.last.versions.has(k));

  /* ---------------------------------------------- reading a file ------------------------------------------ */

  function hash(text) {
    let a = 5381, b = 52711;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = ((a * 33) ^ c) >>> 0; b = ((b * 31) + c) >>> 0; }
    return `x${a.toString(36)}${b.toString(36)}`;
  }
  /** {id, seen, doc, past, shareId, by, at, gone, versions: Map key -> edited} | {error} | {newer: true} */
  function read(data) {
    if (!isObj(data) || !isObj(data.doc) || !Array.isArray(data.doc.items)) return { error: 'it does not contain a P&ID drawing' };
    const s = isObj(data.sync) ? data.sync : {};
    if (+data.version > PID.Export.FORMAT_VERSION || +s.v > V || PID.Model.schemaOf(data.doc) > PID.Model.SCHEMA) return { newer: true };
    const found = PID.Model.inspect(data.doc);
    if (!found.ok) return { error: found.problems.join('; ') }; // without the items that cannot be read they would look deleted
    const deep = (v, n) => v !== null && typeof v === 'object' && (n > 200 || Object.values(v).some(x => deep(x, n + 1)));
    if (deep(data.doc, 0)) return { error: 'the drawing in it is damaged' }; // the browser could not store it
    let json;
    try { json = pure(data.doc, data.project); } catch (e) { return { error: 'the drawing in it is damaged' }; }
    return {
      id: S.validId(s.id) ? s.id : `${hash(JSON.stringify([json.items, json.sheet, json.settings, json.sheets]))}.1`, // written by an older version of the app
      seen: S.readSeen(s.seen), doc: json, past: data.past, shareId: String((data.project && data.project.shareId) || ''), by: String(s.by || '').slice(0, 60), at: String(s.at || '').slice(0, 40),
      gone: strings(data.gone, MAX_GONE), versions: new Map((Array.isArray(data.versions) ? data.versions : []).filter(v => isObj(v) && v.key && !v.auto).map(v => [String(v.key), +v.edited || 0])),
    };
  }
  /** What a project made from this file starts with: {share, states}. own = it becomes a project of its own. */
  function identity(data, own) {
    const f = read(data);
    if (f.error || f.newer) return null;
    symbols(f.doc);
    if (own) return { share: { id: PID.uid('share'), seen: {}, file: [], gone: [] }, states: [] };
    return { share: { id: idOf(f), seen: S.plus(f.seen, f.id), file: [], gone: f.gone }, states: S.untail({ id: f.id, seen: f.seen, doc: f.doc }, f.past) };
  }

  /** Newer versions of own components replace the ones in the library, or the next save would bring the old ones back. */
  function symbols(json) {
    for (const id of Object.keys(json.customSymbols || {})) {
      const d = json.customSymbols[id], cur = PID.Symbols.get(id);
      if (!isObj(d) || (cur && !cur.custom) || (cur && (+cur.updatedAt || 0) >= (+d.updatedAt || 0))) continue;
      const reg = PID.Symbols.registerCustom(Object.assign({}, d, { id }));
      if (cur && reg && PID.Store.putLibrarySymbol) PID.Store.putLibrarySymbol(PID.clone(reg));
    }
  }
  /** Keep a drawing that is about to be replaced as a version of the project, on this computer only. false: there was no room for it,
   *  and then nothing may be replaced. */
  async function keep(pid, name, note, json) {
    if (await PID.Store.putVersion({ projectId: pid, name, note, auto: false, local: true, createdAt: Date.now(), doc: json })) return true;
    UI.toast('Nothing was changed: this browser has no room left to keep the drawing that would have been replaced.', { type: 'error', timeout: 0 });
    return false;
  }
  /** The sheet that is open here. */
  const sheetNow = () => { const s = doc().data.sheets; return s ? s.active : ''; };

  /** Show a drawing with the changes of somebody else. step = the same for the earlier steps of the undo list; null: undo ends here.
   *  The open sheet stays open. When it is gone, the one next to it is shown. */
  function show(json, step, gone) {
    const p = json.$project, out = Object.assign({}, json, { meta: doc().data.meta });
    delete out.$project;
    PID.History.rebase(out, step);
    if (gone && PID.Editor) PID.Editor.zoomFit();
    const cur = PID.app.project;
    if (!p || !cur || (p.name === cur.name && p.description === (cur.description || ''))) return;
    const renamed = p.name !== cur.name;
    Object.assign(cur, p); // at once, or the old name would be written back
    PID.Store.updateProject(cur.id, p);
    if (renamed) PID.Projects.refreshTitle();
  }
  const WHOLE = /^sheets\/([^/]*)(?:\/items\/([^/]*))?$/; // key of a whole sheet or a whole item
  /** For the undo list: puts the changes from base to theirs into another step of it. What was decided now counts there too when
   *  the value was the same; else a value that the other side has changed as well stays, and undo does not touch it. What was
   *  deleted there and shall stay here stays in every step. beside() = the step next to this one: an item that undo cannot take
   *  away, because somebody else has worked on it, stays as it is there.
   *  The function has .notes (numbers given twice) and .stays (names of the items that undo could not take away) after a call, and
   *  .after(prev): this one and the one before it as one. */
  function step(base, theirs, conflicts) {
    const lean = json => { const d = me.lean && S.delta(me.lean, json); me.lean = me.lean ? S.patch(me.lean, d) : json; return me.lean; }; // equal parts are held once
    const b = lean(base), t = lean(theirs), decided = new Map(conflicts.map(c => [c.key, c]));
    const kept = new Set(conflicts.filter(c => WHOLE.test(c.key) && c.pick === 'mine' && c.value !== undefined).map(c => c.key));
    const fn = (json, redo, beside) => {
      const stays = fn.stays = [];
      const own = Object.assign({}, L.clean(json), { $project: b.$project });
      const pick = (key, v, w) => {
        const c = decided.get(key), at = WHOLE.exec(key);
        if (c && L.same(c.value, v)) return c.pick;
        if (redo && !(at && (v === undefined || w === undefined))) return undefined; // redo: what was done here once more
        const pageOf = j => L.pages(j).find((p, i, l) => p.id === at[1] || l.length === 1), near = at && v === undefined && beside(), page = near && pageOf(near);
        const it = page && at[2] ? PID.MergeLines.whole(page.items, (pageOf(b) || {}).items, at[2], near.customSymbols) : page;
        if (it) stays.push(it.tag || it.lineNo || it.name || it.text || 'An item');
        return it ? { value: it } : 'theirs';
      };
      const r = L.merge(b, own, t, Object.assign(pick, { kept }));
      delete r.doc.$project;
      fn.notes = r.notes;
      return r.doc;
    };
    fn.after = prev => (prev.to && L.same(prev.to, b) ? step(prev.from, t, prev.conflicts.concat(conflicts)) : null);
    return Object.assign(fn, { from: b, to: t, conflicts });
  }

  /**
   * Take the changes of a project file into the open project. from = its name for messages.
   * opts.copy = it is a single copy, not the linked file. opts.replace = the file was chosen to be overwritten. opts.still() = is it
   * still the linked file? opts.busy() = is somebody in the middle of something? opts.fresh() = does the file still hold this?
   * opts.quiet = nobody can be asked. opts.got.versions = how many saved versions came with it.
   * -> 'same' (nothing new) | 'merged' | 'mine' (the own drawing stays) | 'replaced' | 'later' (not decided) | 'ask' (quiet) | 'busy' | 'error' |
   * 'newer' (written by a newer app) | 'foreign' (another project), and for a copy 'lost' (nothing in common any more).
   */
  async function take(data, from, opts = {}) {
    const pid = me.pid, d = doc(), f = read(data);
    if (f.error) return 'error';
    if (f.newer) return 'newer';
    if (opts.replace ? !me.id || f.shareId !== me.id : me.id && f.shareId && f.shareId !== me.id) return 'foreign';
    const state = { id: f.id, seen: f.seen, doc: f.doc };
    const memory = await remember(pid, S.untail(state, f.past));
    const busy = () => d.dirty || !!(opts.busy && opts.busy());
    if (me.pid !== pid || doc() !== d || busy()) return 'busy'; // something was begun while the file was read
    const rev = d.rev, had = me.seen, own = mine(), p = S.plan(memory, { doc: own, seen: had, file: opts.copy ? [f.id] : me.file }, state);
    const same = () => me.pid === pid && doc() === d && d.rev === rev && me.seen === had;
    /** After a question or a wait: as soon as nobody is in the middle of something. false: the drawing is another one by now. */
    const still = async () => { while (same() && busy()) await new Promise(r => setTimeout(r, 300)); return same(); }; // eslint-disable-line no-await-in-loop
    const settle = contains => { // from here to the end of the function without a wait: the drawing has just been shown
      me.seen = contains;
      if (!me.id) me.id = idOf(f);
      if (!opts.copy && (!opts.still || opts.still())) { me.file = [f.id]; me.last = f; }
      if (f.gone.some(k => !me.gone.includes(k))) me.gone = Array.from(new Set(me.gone.concat(f.gone))).slice(-MAX_GONE);
    };
    let out = 'same';
    if (p.kind === 'old' || p.kind === 'apart') {
      if (opts.copy) return 'lost';
      if (opts.quiet) return 'ask';
      const c = await choose(from, p.kind === 'old', f, own);
      if (!c) return 'later';
      if (opts.fresh && !await opts.fresh()) return 'busy'; // the question was about something that is no longer in the file
      if (!await still()) return 'busy';
      if (!await keep(pid, c === 'mine' ? `From ${from}` : `Before loading ${from}`, '', c === 'mine' ? f.doc : own)) return 'later';
      if (!await still()) return 'busy';
      if (c === 'theirs') { symbols(f.doc); show(L.flat(f.doc, sheetNow()), null, true); }
      settle(c === 'mine' || p.kind === 'old' ? p.seen : S.plus(f.seen, f.id));
      out = c === 'mine' ? 'mine' : 'replaced';
    } else if (p.kind === 'merge') {
      let m = L.merge(p.base, own, f.doc, null, sheetNow());
      if (m.conflicts.length) {
        if (opts.quiet) return 'ask';
        const picks = await ask(m, f, from);
        if (!picks) return 'later';
        if (!await still()) return 'busy';
        m = L.merge(p.base, own, f.doc, picks, sheetNow());
      }
      if (!p.exact) {
        if (!await keep(pid, `Before combining with ${from}`, 'The last common state was no longer known, so something that was deleted or taken back on one computer may have come back.', own)) return 'later';
        if (!await still()) return 'busy';
      }
      if (!L.equal(m.doc, own)) { symbols(m.doc); show(m.doc, step(p.base, f.doc, m.conflicts), m.sheetGone); } else if (!L.equal(f.doc, p.base)) PID.History.rebase(null, step(p.base, f.doc, m.conflicts)); // nothing to show, but the steps before this one do not have it yet
      settle(p.seen);
      note(m, f, from, p.exact);
      out = 'merged';
    } else {
      if (p.kind === 'same' && p.base && !L.equal(f.doc, p.base)) PID.History.rebase(null, step(p.base, f.doc, [])); // both have done the same
      settle(p.seen);
    }
    const n = await takeVersions(pid, data, f);
    if (opts.got) opts.got.versions = n;
    return out;
  }

  /** Tell the user what came in. Somebody who works at the same time sends something every few seconds: one line for that. */
  let told = null;
  /** Numbers that two people have given at the same time. Also after undo has brought one of them back (js/history.js). */
  function twice(notes, by) {
    UI.toast(`Given here and by ${by || 'another computer'} at the same time: ${notes.slice(0, 6).map(x => `${x.kind.toLowerCase()} ${x.value}`).join(', ')}${notes.length > 6 ? ' …' : ''}. Renumber one of each.`, { type: 'warn', timeout: 0 });
  }
  /** Undo has no effect on something: say why. */
  function stays(names) {
    const l = Array.from(new Set(names)), one = l.length === 1;
    UI.toast(`${l.slice(0, 4).join(', ')}${l.length > 4 ? ' …' : ''} ${one ? 'stays' : 'stay'}: somebody else has worked on ${one ? 'it' : 'them'} since then.`, { type: 'info', timeout: 6000 });
  }
  function note(m, f, from, exact) {
    if (m.notes.length) twice(m.notes, f.by);
    if (!m.theirs.total) return;
    const by = f.by || 'another computer', t = Date.now(), n = m.theirs, more = told && told.pid === me.pid && told.by === by && t - told.time < SAME_PERSON;
    const sum = more ? told.sum : { added: 0, removed: 0, changed: 0, other: 0 };
    for (const k of Object.keys(sum)) sum[k] += n[k];
    const text = () => `Took over changes from "${from}": ${L.summary(sum)} by ${by}`;
    if (told && told.toast) told.toast.close();
    const toast = UI.toast(`${exact ? '' : 'Please check the drawing: the last common state was no longer known. '}Drawing updated: ${L.summary(n)} by ${by}.${m.healed ? ` ${plural(m.healed, 'line end')} connected again.` : ''}`, { type: exact ? 'info' : 'warn', timeout: exact ? 4000 : 0 });
    if (more) { told.time = t; told.toast = toast; told.record.then(r => { if (r) PID.Store.updateActivity(Object.assign({}, r, { time: t, text: text() })); }); } else told = { pid: me.pid, by, sum, time: t, toast, record: Promise.resolve(PID.History.log('import', text())) };
  }

  /* ---------------------------------------------- saved versions ------------------------------------------- */

  const vkey = v => v.key || v.id;
  /** The named versions and issued revisions of a project for its file: {list, head}. The first one is the difference from
   *  the drawing in the file (addVersions), each other one from the version before it. pairs = differences already known. */
  async function pack(pid, pairs) {
    const list = [];
    let prev = null, head = null, chars = 0;
    const whole = async v => { if (!v.json) { const full = await PID.Store.getVersion(v.id); v.json = full && isObj(full.doc) && Array.isArray(full.doc.items) ? pure(full.doc) : 'none'; } return v.json; };
    for (const v of (await PID.Store.listVersions(pid)).filter(x => !x.auto && !x.damaged && !x.local).slice(0, MAX_VERSIONS)) {
      /* eslint-disable no-await-in-loop */
      const pair = prev && `${vkey(prev)} ${vkey(v)}`;
      let d = pair ? pairs.get(pair) : '';
      if (d === undefined || !prev) {
        if (await whole(v) === 'none') continue;
        if (prev) pairs.set(pair, d = JSON.stringify(S.delta(await whole(prev), v.json) || null)); else head = v.json;
      }
      /* eslint-enable no-await-in-loop */
      if ((chars += d.length) > MAX_VERSION_CHARS) break;
      list.push({ key: vkey(v), name: v.name, note: v.note || '', createdAt: v.createdAt, edited: v.edited || 0, by: v.by || '', revision: v.revision || null, d });
      if (prev) prev.json = null;
      prev = v;
    }
    return { list, head };
  }
  /** The same for the open project, once after every change of its versions. */
  async function packVersions(pid) {
    while (me.pid === pid && (!me.vs || me.vs.n !== me.vn)) { const n = me.vn, m = me.pairs, r = await pack(pid, m); if (me.pairs === m) me.vs = Object.assign(r, { n }); } // eslint-disable-line no-await-in-loop
    return me.pid === pid ? me.vs : null;
  }
  /** Put the versions into a file that is about to be written; state = what stamp gave. */
  async function addVersions(pid, payload, state, gone) {
    const v = pid === me.pid ? await packVersions(pid) : await pack(pid, new Map());
    if (!v) return;
    payload.versions = v.list.map((x, i) => (i ? x : Object.assign({}, x, { d: JSON.stringify(S.delta(state.doc, v.head) || null) })));
    payload.gone = pid === me.pid ? me.gone : gone || [];
    state.versions = new Map(v.list.map(x => [x.key, x.edited]));
  }
  /** Each saved version of a file with its drawing: [version, drawing]. The first one hangs on the drawing of the file. */
  function* unpack(list, json) {
    for (const v of list) {
      try { json = isObj(v.doc) ? pure(v.doc) : S.patch(json, JSON.parse(v.d)); } catch (e) { return; }
      if (!isObj(json) || !Array.isArray(json.items)) return;
      const own = Object.assign({}, json);
      delete own.$project;
      yield [v, own];
    }
  }
  /** The versions of any project file, each with its whole drawing (for the import). */
  function versionsOf(data) {
    const list = (Array.isArray(data.versions) ? data.versions : []).filter(isObj);
    return list.every(v => v.doc) ? list : Array.from(unpack(list, pure(data.doc, data.project)), ([v, json]) => Object.assign({}, v, { doc: json, d: undefined }));
  }
  /** Take over the versions of a file: new ones, new names, and what was deleted. Resolves how many are new. */
  async function takeVersions(pid, data, f) {
    const gone = new Set(me.gone), all = (Array.isArray(data.versions) ? data.versions : []).slice(0, 4 * MAX_VERSIONS).filter(v => isObj(v) && typeof v.key === 'string' && v.key.length < 60 && !v.auto);
    let n = 0;
    if (!all.length && !gone.size) return n;
    /* eslint-disable no-await-in-loop */
    const have = new Map((await PID.Store.listVersions(pid)).filter(v => !v.auto).map(v => [vkey(v), v]));
    const fresh = v => !have.has(v.key) && !gone.has(v.key), last = all.map(fresh).lastIndexOf(true);
    for (const [v, json] of unpack(all.slice(0, last + 1), f.doc)) { // the ones in between are needed to get to the next one
      if (!fresh(v)) continue;
      const put = await PID.Store.putVersion({ projectId: pid, key: v.key, name: String(v.name || 'Version').slice(0, 160), note: String(v.note || ''), createdAt: PID.clamp(+v.createdAt || Date.now(), 0, Date.now()), edited: +v.edited || 0, by: String(v.by || '').slice(0, 60), revision: isObj(v.revision) ? v.revision : null, auto: false, doc: json, thumb: await PID.History.makeThumb(json) });
      if (put) n++;
    }
    for (const v of all) { const old = have.get(v.key); if (old && !gone.has(v.key) && +v.edited > (old.edited || 0)) await PID.Store.updateVersion(old.id, { name: String(v.name || old.name).slice(0, 160), note: String(v.note || ''), edited: +v.edited }); }
    for (const k of gone) if (have.has(k)) await PID.Store.deleteVersion(have.get(k).id);
    /* eslint-enable no-await-in-loop */
    return n;
  }
  /** A version was deleted here: it goes in the other copies too. */
  function versionGone(v) {
    if (!me.pid || !v || v.projectId !== me.pid || v.auto || v.local) return;
    me.gone = me.gone.filter(k => k !== vkey(v)).concat(vkey(v)).slice(-MAX_GONE);
    if (me.id) PID.Store.updateProject(me.pid, { doc: doc().toJSON(), share: record(me.pid) });
  }

  /* ---------------------------------------------- questions ------------------------------------------------ */

  /** A window with a question that may come up by itself: keys that were meant for the drawing (arrows, Enter, the space bar) must
   *  not answer it. The focus is on its text. */
  function question(opts) {
    const m = UI.modal(Object.assign({ className: 'share-modal', closeOnBackdrop: false }, opts)), text = m.body.firstElementChild;
    let t = Date.now();
    text.tabIndex = -1;
    text.setAttribute('autofocus', '');
    m.backdrop.addEventListener('keydown', e => { if (!e.repeat && Date.now() - t > 1000) return; t = Date.now(); e.preventDefault(); e.stopImmediatePropagation(); }, true);
  }

  /** The same field was changed here and there. Resolves {key: 'mine' | 'theirs'} or null. */
  function ask(m, f, from) {
    return new Promise(resolve => {
      const picks = {}, who = f.by || 'In the file';
      let out = null;
      const all = [];
      const set = v => { for (const [c, a, b] of all) { picks[c.key] = v; a.checked = v === 'mine'; b.checked = v === 'theirs'; } };
      const rows = m.conflicts.map((c, i) => {
        picks[c.key] = c.pick;
        const radio = (v, text) => { const r = el('input', { type: 'radio', name: `merge-${i}`, 'aria-label': `${c.item || c.sheet} ${c.field}: ${v === 'mine' ? 'yours' : who}` }); r.checked = c.pick === v; r.addEventListener('change', () => { picks[c.key] = v; }); return [r, el('label', { class: 'share-pick' }, r, el('span', null, text))]; };
        const [a, la] = radio('mine', c.mine), [b, lb] = radio('theirs', c.theirs);
        all.push([c, a, b]);
        return el('tr', null, el('td', null, el('span', { class: 'mono' }, c.item || c.sheet || 'Drawing'), c.item && c.sheet ? el('div', { class: 'dim small' }, c.sheet) : null), el('td', null, c.field), el('td', { class: 'dim' }, c.base), el('td', null, la), el('td', null, lb));
      });
      question({
        title: 'Changed here and in the file', width: 900, onClose: () => resolve(out),
        body: [el('p', { class: 'xl-sum' }, `${plural(m.conflicts.length, 'value')} ${m.conflicts.length === 1 ? 'was' : 'were'} changed both here and in "${from}". Choose which to keep. All other changes are combined.`),
          el('div', { class: 'xl-list' }, el('table', { class: 'tags-table' }, el('thead', null, el('tr', null, ['Item', 'Field', 'Before', 'Yours', who].map(h => el('th', { scope: 'col' }, h)))), el('tbody', null, rows)))],
        buttons: [{ label: 'All mine', left: true, onClick: () => { set('mine'); return false; } }, { label: `All from ${f.by || 'the file'}`, left: true, onClick: () => { set('theirs'); return false; } },
          { label: 'Decide later' }, { label: 'Combine', primary: true, onClick: () => { out = picks; return true; } }],
      });
    });
  }
  /** There is no state that both know, or the file is an older one: only one of the two can stay. */
  function choose(from, old, f, own) {
    const items = j => [j.items].concat(((j.sheets && j.sheets.list) || []).map(s => s.items || [])).reduce((n, l) => n + l.length, 0);
    return new Promise(resolve => {
      let out = null;
      question({
        title: old ? 'The file is an older one' : 'Two different drawings', width: 560, onClose: () => resolve(out),
        body: [el('p', null, old ? `"${from}" holds an earlier state of this project${f.at ? ` (${PID.fmtDate(Date.parse(f.at))}${f.by ? `, ${f.by}` : ''})` : ''}. Everything in it is in your drawing already, or was changed since then.` : `"${from}" and this project have no common state that is still known, so their changes cannot be combined.`),
          el('p', null, `The drawing in the file has ${plural(items(f.doc), 'item')}, yours ${plural(items(own), 'item')}. The one you do not choose is kept under Versions.`)],
        buttons: [{ label: 'Decide later' }, { label: 'Use the file', onClick: () => { out = 'theirs'; return true; } }, { label: 'Keep my drawing', primary: true, onClick: () => { out = 'mine'; return true; } }],
      });
    });
  }

  /** A file belongs to a project that is in this browser already. Resolves 'take' (its changes go into that one), 'own'
   *  (a project of its own) or null. file = name of the file that project is saved to. have = null: the project is not in this
   *  browser, but this file of it is in the projects folder. */
  function known(from, have, file) {
    return new Promise(resolve => {
      let out = null;
      question({
        title: have ? 'This project is here already' : 'This project is in the projects folder already', width: 560, onClose: () => resolve(out),
        body: [el('p', null, have ? `"${from}" is a copy of the project "${have.name}" in this browser${file ? `, which is saved to "${file}"` : ''}.` : `"${from}" is a copy of the project in "${file}" in the projects folder. Other people may be working on that one.`),
          el('p', null, 'Its changes can be combined with that project, or it becomes a project of its own that has nothing to do with the other one any more.')],
        buttons: [{ label: 'Cancel' }, { label: 'Separate project', onClick: () => { out = 'own'; return true; } }, { label: 'Combine', primary: true, onClick: () => { out = 'take'; return true; } }],
      });
    });
  }

  /** File ▸ Import ▸ Changes from a copy…: a copy of this project that was changed somewhere else. */
  async function mergeFile(file, given) {
    const f = file || await UI.pickFile('.json,.pid.json,application/json');
    if (!f || !doc()) return null;
    if (document.activeElement) document.activeElement.blur(); // what is being typed is entered first
    if (doc().dirty) doc().commit('Edit');
    let data = given;
    if (!data) { try { data = JSON.parse(await UI.readText(f)); } catch (e) { UI.toast(`"${f.name}" is not a valid project file.`, { type: 'error' }); return null; } }
    const got = { versions: 0 };
    let d0, rev, res = 'busy';
    for (let i = 0; res === 'busy' && i < 6; i++) { // the linked file may just be taken over as well
      if (i) await new Promise(r => setTimeout(r, 500)); // eslint-disable-line no-await-in-loop
      d0 = doc(); rev = d0.rev;
      res = await take(data, f.name, { copy: true, got, busy: PID.FileLink && PID.FileLink.inHand }); // eslint-disable-line no-await-in-loop
    }
    if (res === 'same' || res === 'merged') PID.bus.emit('share:merged', { projectId: me.pid });
    const say = { foreign: [`"${f.name}" is not a copy of this project, so its changes cannot be told. Use File ▸ Import ▸ Project file to open it as a project of its own.`, 'warn'],
      lost: [`"${f.name}" and this project have no common state that is still known here. Import it as a project of its own and compare the two.`, 'warn'],
      error: [`"${f.name}" cannot be read: ${read(data).error}.`, 'error'], newer: [`"${f.name}" was written by a newer version of P&ID Designer. Update this one first.`, 'warn'],
      busy: ['The drawing was changed meanwhile. Import the copy again.', 'warn'] }[res] || (d0.rev === rev && (res === 'same' || res === 'merged') ? [got.versions ? `The drawing in the copy has no other changes. ${plural(got.versions, 'saved version')} came with it.` : 'The copy has no other changes.', 'info'] : null);
    if (say) UI.toast(say[0], { type: say[1], timeout: 9000 });
    return res;
  }

  function init() {
    PID.Commands.register('share.mergeFile', { label: 'Import changes from a copy…', icon: 'git-branch', group: 'file', enabled: () => !!me.pid, run: a => mergeFile(a && a.file) });
    PID.bus.on('doc:commit', () => { me.cache = null; }); // js/sheets.js changes the list of sheets without counting it in doc.rev
    PID.bus.on('versions:change', e => { if (e && e.projectId === me.pid) me.vn++; });
    PID.bus.on('project:deleted', e => { PID.Store.setMeta(KEY(e.id), null); });
    PID.bus.on('projects:change', async e => {
      if (!e || e.op !== 'put' || !e.remote || e.id !== me.pid) return;
      const p = (await PID.Store.listProjects()).find(x => x.id === e.id), r = p && p.share;
      if (!r || p.id !== me.pid || (me.id && me.id !== r.id)) return;
      // a tab that does not have the project open has exported it: the drawing here comes from that state, when it has all the state is made of
      if (S.validId(r.out) && S.covers(S.plus(me.seen, r.out), S.readSeen(r.seen))) me.seen = S.plus(me.seen, r.out);
      if (!me.id) { me.id = r.id; PID.bus.emit('share:known', { projectId: p.id }); } // another tab has started to share it
    });
  }

  PID.Share = { init, open, record, seen, userName, stamp, written, linked, separate, outdated, inFile, twice, stays, read, identity, remember, projectOf, known, take, addVersions, packVersions, versionsOf, versionGone, mergeFile, last: () => me.last, _me: me };
})(window.PID);
