/* P&ID Designer — history.js
 * Undo / redo (snapshot based), autosave, the persistent project activity log, automatic and named versions,
 * drawing revisions, version preview / compare (diff by item id), and the History + Versions side panels.
 * See ARCHITECTURE.md §8.
 *
 * Undo model: every doc 'commit' pushes {label, time, snap} where snap = JSON string of doc.toJSON(). Undo / redo /
 * jump load a snapshot with doc.load(json, 'undo'|'redo') and never create entries. A load with reason 'open' (or
 * 'new') resets the stack; any other load (e.g. 'restore', 'import') pushes an undoable entry.
 *
 * Autosave: a commit (or an undo / redo) schedules a debounced write of the open project through PID.Store. A failed
 * write is retried with back-off; PID.History.pending stays true until the drawing is stored.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const el = UI.el;

  const MAX_ENTRIES = 300;
  const MAX_SNAP_CHARS = 48 * 1024 * 1024; // memory budget of the undo stack (sum of snapshot lengths)
  const MAX_REBASES = 40;                  // times that changes from another computer are kept for the steps before them
  const SAVE_DELAY = 800;
  const THUMB_INTERVAL = 20 * 1000;
  const AUTO_VERSION_INTERVAL = 10 * 60 * 1000;
  const COALESCE_MS = 60 * 1000;
  const ACTIVITY_PAGE = 100;    // records per page in the activity feed
  const PRUNE_EVERY = 100;      // activity adds between cap checks
  const RETRY_DELAYS = [3000, 10000, 30000, 60000];
  const THUMB_W = 320;
  const LS_UI = 'pid.ui.history';

  /* ================================================================================================================
   * State
   * ============================================================================================================== */

  let clock = () => Date.now();
  const now = () => clock();

  const state = {
    inited: false,
    doc: null,
    unbindDoc: null,
    entries: [],
    index: -1,
    snapChars: 0,
    trimmed: 0,             // undo steps dropped by the cap since the stack was reset
    rebases: [],            // changes from other computers for the steps before them: [{n, fn, redo: Set of steps}]
    rebased: 0,             // how many there were; entry.at = how many of them its snapshot contains
    applying: false,        // History is loading a snapshot itself (undo / redo / jump)
    loadLabel: null,        // label for the next non-'open' load (e.g. 'Restore "Version 2"')
    baseLabel: null,        // label for the next 'open' reset
    quiet: 0,               // > 0: commits do not create 'edit' activity records

    // autosave
    saveTimer: null,
    retryTimer: null,
    retries: 0,
    saving: 0,
    chain: Promise.resolve(true),
    dirtyPid: null,         // project the unsaved changes belong to
    lastSave: 0,
    lastThumb: 0,
    thumbTimer: null,
    saveState: 'idle',      // idle | pending | saving | saved | error

    // automatic versions
    autoRef: null,          // time of the newest automatic version (null while unknown)
    editsSinceAuto: 0,
    autoBusy: false,

    // activity
    actChain: Promise.resolve(null),
    lastEdit: null,
    addsSincePrune: 0,

    // UI data
    versions: [],
    versionsPid: null,
    act: { pid: null, records: [], more: false, loading: false, token: 0, total: 0, filters: new Set(), query: '' },
  };

  /* ================================================================================================================
   * Small helpers
   * ============================================================================================================== */

  const pad2 = n => String(n).padStart(2, '0');
  const project = () => (PID.app && PID.app.project) || null;
  const projectId = () => (project() ? project().id : null);
  const iconEl = (name, size = 14, cls = '') => el('span', { class: ['hx-ic', cls], html: UI.icon(name, size), 'aria-hidden': 'true' });

  function exactTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return `${PID.fmtDate(ts)}:${pad2(d.getSeconds())}`;
  }
  function timeHM(ts) {
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  /** Relative time measured against the (injectable) History clock. */
  function relative(ts) { return ts ? PID.fmtRelative(ts + (Date.now() - now())) : ''; }
  function dayLabel(ts) {
    const day = PID.fmtDay(ts);
    const t = new Date(now());
    if (day === PID.fmtDay(t)) return 'Today';
    t.setDate(t.getDate() - 1);
    if (day === PID.fmtDay(t)) return 'Yesterday';
    try {
      return new Date(ts).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    } catch (e) { return day; }
  }
  /** <time> with a live relative label and the exact time as tooltip. */
  function relTime(ts, cls = '') {
    return el('time', { class: ['hx-reltime', cls], 'data-ts': String(ts || ''), datetime: ts ? new Date(ts).toISOString() : null, title: exactTime(ts) }, relative(ts));
  }
  function refreshRelTimes(root) {
    (root || document).querySelectorAll('time.hx-reltime[data-ts]').forEach(t => {
      const ts = +t.getAttribute('data-ts');
      if (ts) t.textContent = relative(ts);
    });
  }
  function slug(s) {
    return String(s || 'untitled').trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 60) || 'untitled';
  }
  function plural(n, one, many) { return `${n} ${n === 1 ? one : (many || one + 's')}`; }
  function truncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function toast(msg, type, opts) { try { return UI.toast(msg, Object.assign({ type }, opts || {})); } catch (e) { return null; } }
  function readPref(key, def) {
    try { const v = JSON.parse(localStorage.getItem(`${LS_UI}.${key}`)); return v === null || v === undefined ? def : v; } catch (e) { return def; }
  }
  function writePref(key, v) { try { localStorage.setItem(`${LS_UI}.${key}`, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  function statsText(st) {
    st = st || {};
    if (!st.components && !st.pipes) return st.items ? plural(st.items, 'item') : 'Empty drawing';
    return `${plural(st.components || 0, 'component')} · ${plural(st.pipes || 0, 'line')}`;
  }

  /* ---------------------------------------------- action kinds ----------------------------------------------- */

  /** Undo-entry kinds → icon. */
  const KIND_ICON = {
    open: 'folder-open', add: 'plus', move: 'move', delete: 'trash', pipe: 'pipe', text: 'text', rotate: 'rotate-cw',
    edit: 'edit', sheet: 'file-text', restore: 'restore', revision: 'git-branch', undo: 'undo', redo: 'redo', import: 'upload',
  };
  /** Classify a commit label into an action kind (labels come from many modules, so this is heuristic). */
  function kindOf(label) {
    const s = String(label || '').toLowerCase().trim();
    if (/^(undo|revert|back to)/.test(s)) return 'undo';
    if (/^(redo|forward to)/.test(s)) return 'redo';
    if (/restore/.test(s)) return 'restore';
    if (/revision/.test(s)) return 'revision';
    if (/^import/.test(s)) return 'import';
    if (/^(open|load|new project|create)/.test(s)) return 'open';
    if (/(delete|remove|^cut\b|clear|erase)/.test(s)) return 'delete';
    if (/(rotate|flip|mirror)/.test(s)) return 'rotate';
    if (/(move|nudge|align|distribute|drag|arrange|reorder|bring|send|to front|to back|resize|scale)/.test(s)) return 'move';
    if (/(pipe|line|route|connect|vertex|segment|reverse|straighten|split|heal|join|bend)/.test(s)) return 'pipe';
    if (/^(add|place|insert|paste|duplicate|drop|new)/.test(s)) return 'add';
    if (/(text|label|note|tag|renumber|caption)/.test(s)) return 'text';
    if (/(sheet|title|border|legend|zone|abbreviation|page|setting|grid|header)/.test(s)) return 'sheet';
    return 'edit';
  }

  /** Persistent activity kinds: icon and label (filters / CSV). */
  const ACT_KINDS = {
    create: { icon: 'file-plus', label: 'Created' },
    open: { icon: 'folder-open', label: 'Opened' },
    edit: { icon: 'edit', label: 'Edit' },
    version: { icon: 'save', label: 'Version' },
    restore: { icon: 'restore', label: 'Restore' },
    revision: { icon: 'git-branch', label: 'Revision' },
    export: { icon: 'download', label: 'Export' },
    import: { icon: 'upload', label: 'Import' },
    rename: { icon: 'tag', label: 'Rename' },
    symbol: { icon: 'component', label: 'Symbol' },
  };
  const ACT_FILTERS = [
    { id: 'edit', label: 'Edits', kinds: ['edit'] },
    { id: 'version', label: 'Versions', kinds: ['version', 'restore'] },
    { id: 'revision', label: 'Revisions', kinds: ['revision'] },
    { id: 'project', label: 'Project', kinds: ['create', 'open', 'rename'] },
    { id: 'files', label: 'Import / export', kinds: ['import', 'export'] },
    { id: 'symbol', label: 'Symbols', kinds: ['symbol'] },
  ];
  function activeKinds() {
    const out = [];
    ACT_FILTERS.forEach(f => { if (state.act.filters.has(f.id)) out.push(...f.kinds); });
    return out;
  }

  /* ================================================================================================================
   * Undo / redo
   * ============================================================================================================== */

  function bind(doc) {
    if (!doc || doc === state.doc) return;
    if (state.unbindDoc) state.unbindDoc();
    state.doc = doc;
    const offCommit = doc.on('commit', onCommit);
    const offChange = doc.on('change', onDocChange);
    state.unbindDoc = () => { offCommit(); offChange(); };
    resetStack('New drawing');
  }
  function ensureBound() {
    if (PID.app && PID.app.doc && PID.app.doc !== state.doc) bind(PID.app.doc);
    return !!state.doc;
  }
  function snapshot() { return JSON.stringify(state.doc.toJSON()); }

  function onCommit(e) {
    const label = String((e && e.label) || 'Edit');
    pushEntry({ label, time: now(), snap: snapshot(), kind: kindOf(label) });
    markDirty();
    if (!state.quiet) logEdit(label);
    noteAutoVersion();
  }

  function onDocChange(e) {
    if (!e) return;
    refreshUndoButtons();
    if (e.kind === 'sheet' || e.kind === 'reset') scheduleRevisionsRefresh();
    if (e.kind !== 'reset' || state.applying) return;
    const reason = e.reason || 'open';
    if (reason === 'open' || reason === 'new') {
      cancelPendingSave();
      resetStack(state.baseLabel || 'Opened project');
      state.baseLabel = null;
      return;
    }
    if (reason === 'undo' || reason === 'redo') return; // someone else drives a snapshot load; nothing to record
    if (reason === 'sheet') return; // js/sheets.js switched the visible sheet (navigation, not an edit)
    const label = state.loadLabel || labelForReason(reason);
    pushEntry({ label, time: now(), snap: snapshot(), kind: reason === 'restore' ? 'restore' : reason === 'import' ? 'import' : kindOf(label) });
    markDirty();
    if (!state.quiet && !state.loadLabel) logEdit(label);
  }
  function labelForReason(reason) {
    const map = { restore: 'Restore version', import: 'Import drawing', sample: 'Load sample', template: 'Apply template', paste: 'Paste drawing' };
    return map[reason] || 'Load drawing';
  }

  /** A project was (re)opened. Changes still waiting for the debounced save belong to the previous project: they
   *  are written there (normally Projects flushes before opening, so there is nothing left to do). */
  function cancelPendingSave() {
    const pending = state.saveTimer || state.retryTimer;
    clearTimeout(state.saveTimer); state.saveTimer = null;
    clearTimeout(state.retryTimer); state.retryTimer = null;
    clearTimeout(state.thumbTimer); state.thumbTimer = null;
    const pid = state.dirtyPid, cur = state.entries[state.index];
    if (pending && pid && cur && (!project() || project().id !== pid)) {
      let json = null;
      try { json = JSON.parse(cur.snap); } catch (err) { json = null; }
      if (json) PID.Store.updateProject(pid, { doc: json, updatedAt: now() });
    }
    state.dirtyPid = null;
    state.retries = 0;
  }

  function resetStack(label) {
    if (!ensureBound()) return;
    const snap = snapshot();
    state.entries = [{ label: label || 'Opened project', time: now(), snap, kind: 'open', base: true, at: state.rebased }];
    state.rebases = [];
    state.index = 0;
    state.snapChars = snap.length;
    state.trimmed = 0;
    emitChange();
  }

  function pushEntry(entry) {
    for (let i = state.entries.length - 1; i > state.index; i--) state.snapChars -= state.entries[i].snap.length; // redo branch
    state.entries.length = state.index + 1;
    entry.at = state.rebased;
    state.entries.push(entry);
    state.snapChars += entry.snap.length;
    // cap the stack (count and memory): keep the base entry, drop the oldest steps after it
    while (state.entries.length > 2 && (state.entries.length > MAX_ENTRIES || state.snapChars > MAX_SNAP_CHARS)) {
      const gone = state.entries.splice(1, 1)[0];
      state.snapChars -= gone.snap.length;
      state.trimmed++;
    }
    state.index = state.entries.length - 1;
    emitChange();
  }

  function applyEntry(i, reason) {
    const e = state.entries[i];
    if (!e || !state.doc) return false;
    let json;
    try { json = drawingOf(e); } catch (err) { console.error('[PID.History] corrupt snapshot', err); return false; }
    const notes = PID.MergeLib && e.notes ? PID.MergeLib.stillTwice(json, e.notes) : [];
    state.applying = true;
    try { state.doc.load(json, reason); } finally { state.applying = false; }
    state.index = i;
    emitChange();
    markDirty();
    if (notes.length) PID.Share.twice(notes);
    if (reason === 'undo' && e.stays && e.stays.length) PID.Share.stays(e.stays);
    e.stays = null;
    return true;
  }

  const updating = new Set(); // steps that drawingOf is at work on
  /** The drawing of a step, with what has come in from other computers since then. */
  function drawingOf(e) {
    const todo = state.rebases.filter(r => r.n > e.at);
    let json = JSON.parse(e.snap);
    if (!todo.length) return json;
    const beside = by => () => { const x = state.entries[state.entries.indexOf(e) + by]; return x && !updating.has(x) ? drawingOf(x) : null; }; // the step next to it, on the side of the current one
    updating.add(e);
    try {
      for (const r of todo) { const redo = r.redo.has(e); json = r.fn(json, redo, beside(redo ? -1 : 1)); e.notes = (e.notes || []).concat(r.fn.notes || []); e.stays = (e.stays || []).concat(r.fn.stays || []); }
    } finally { updating.delete(e); }
    keepSnap(e, JSON.stringify(json));
    return json;
  }
  function keepSnap(e, snap) {
    state.snapChars += snap.length - e.snap.length;
    e.snap = snap;
    e.at = state.rebased;
  }

  /** Somebody else's changes came in (js/share.js): show `json` (null: they do not change what is shown). No step is added.
   *  fn(json, redo, beside) -> json puts the same changes into another step; that is done when somebody goes there, so that undo
   *  takes back only what was done here. Changes that follow each other without own work between them become one (fn.after).
   *  Without fn the drawing is a different one, and undo ends here. */
  function rebase(json, fn) {
    if (!ensureBound()) return false;
    settlePending();
    if (json) { state.applying = true; try { state.doc.load(json, 'sync'); } finally { state.applying = false; } }
    if (fn) {
      const cur = state.entries[state.index], last = state.rebases[state.rebases.length - 1];
      const one = last && fn.after && state.entries.every(e => e === cur || e.at < last.n) && fn.after(last.fn);
      if (one) last.fn = one; else state.rebases.push({ n: ++state.rebased, fn, redo: new Set(state.entries.slice(state.index + 1)) });
      keepSnap(cur, snapshot());
      if (state.rebases.length > MAX_REBASES) { // what needs the oldest one cannot be brought up to date any more
        const first = state.rebases.shift().n, ok = i => state.entries[i] && state.entries[i].at >= first;
        let lo = state.index, hi = state.index; // the steps around the current one without a gap, so that each undo takes back one step
        while (ok(lo - 1)) lo--;
        while (ok(hi + 1)) hi++;
        const stay = state.entries.slice(lo, hi + 1);
        for (const e of state.entries) if (!stay.includes(e)) { state.snapChars -= e.snap.length; state.trimmed++; }
        state.entries = stay;
        state.index = stay.indexOf(cur);
        stay[0].base = true;
      }
      emitChange();
    } else resetStack('Drawing from the file');
    markDirty();
    return true;
  }

  /** Commit uncommitted edits first so they can be undone (and are not lost). */
  function settlePending() {
    if (state.doc && state.doc.dirty) state.doc.commit('Edit');
  }

  function canUndo() { ensureBound(); return state.index > 0 || !!(state.doc && state.doc.dirty); }
  function canRedo() { ensureBound(); return state.index < state.entries.length - 1; }

  function undo() {
    if (!ensureBound()) return false;
    settlePending();
    if (state.index <= 0) return false;
    const label = state.entries[state.index].label;
    const ok = applyEntry(state.index - 1, 'undo');
    if (ok) logEdit(`Undo “${label}”`);
    return ok;
  }
  function redo() {
    if (!ensureBound() || state.index >= state.entries.length - 1) return false;
    const label = state.entries[state.index + 1].label;
    const ok = applyEntry(state.index + 1, 'redo');
    if (ok) logEdit(`Redo “${label}”`);
    return ok;
  }
  /** Go to entry `i` (0 = oldest). Steps over several entries at once. */
  function jumpTo(i) {
    if (!ensureBound()) return false;
    i = Math.floor(+i);
    if (!(i >= 0 && i < state.entries.length) || i === state.index) return false;
    if (state.doc.dirty) {
      settlePending();
      if (i >= state.index) return false; // the redo branch was just replaced by the pending edit
    }
    const back = i < state.index;
    const ok = applyEntry(i, back ? 'undo' : 'redo');
    if (ok) logEdit(back ? `Back to “${state.entries[i].label}”` : `Forward to “${state.entries[i].label}”`);
    return ok;
  }

  function entries() {
    return state.entries.map((e, i) => ({
      index: i, label: e.label, time: e.time, kind: e.kind, base: !!e.base, current: i === state.index, future: i > state.index,
    }));
  }

  function emitChange() {
    updateCommandLabels();
    PID.bus.emit('history:change', { index: state.index, length: state.entries.length, canUndo: canUndo(), canRedo: canRedo() });
  }
  function updateCommandLabels() {
    const u = PID.Commands.get('edit.undo'), r = PID.Commands.get('edit.redo');
    const cu = state.entries[state.index], cr = state.entries[state.index + 1];
    if (u) u.label = state.index > 0 && cu ? `Undo ${truncate(cu.label, 40)}` : 'Undo';
    if (r) r.label = cr ? `Redo ${truncate(cr.label, 40)}` : 'Redo';
  }

  /* ================================================================================================================
   * Autosave
   * ============================================================================================================== */

  function markDirty() {
    const p = project();
    if (!p) return;
    state.dirtyPid = p.id;
    clearTimeout(state.saveTimer);
    clearTimeout(state.retryTimer); state.retryTimer = null;
    state.saveTimer = setTimeout(() => { state.saveTimer = null; save(); }, SAVE_DELAY);
    setSaveState('pending');
  }

  /** Queue a save of the open project (serialised). opts: {thumb: force a thumbnail, unloading: skip it}. */
  function save(opts = {}) {
    const run = state.chain.then(() => doSave(opts));
    state.chain = run.catch(() => false);
    return run;
  }

  /** Fields used to re-create the project record if it vanished (e.g. deleted in another tab). */
  function projectBase(p) {
    return { name: p.name, description: p.description || '', createdAt: p.createdAt || now() };
  }

  async function doSave(opts) {
    const p = project();
    if (!p || !ensureBound()) return false;
    state.saving++;
    setSaveState('saving');
    let result = 'skipped';
    try {
      const t = now();
      const patch = opts.keepTime ? {} : { updatedAt: t };
      if (!opts.unloading) {
        if (opts.thumb || t - state.lastThumb >= THUMB_INTERVAL) {
          state.lastThumb = t;
          clearTimeout(state.thumbTimer); state.thumbTimer = null;
          const thumb = await makeThumb(state.doc.toJSON());
          if (thumb) patch.thumb = thumb;
        } else if (!state.thumbTimer) {
          // throttled: refresh the thumbnail once the interval has passed
          const pid = p.id;
          state.thumbTimer = setTimeout(() => {
            state.thumbTimer = null;
            if (projectId() === pid) save({ thumb: true, keepTime: !state.saveTimer && !state.retryTimer && !(state.doc && state.doc.dirty) });
          }, Math.max(1000, THUMB_INTERVAL - (t - state.lastThumb)));
        }
      }
      if (projectId() !== p.id) return false; // the project was switched while the thumbnail rendered
      patch.doc = state.doc.toJSON(); // always the latest state (taken after any await)
      if (PID.Share) patch.share = PID.Share.record(p.id); // what it contains belongs to it (js/share.js)
      const rec = await PID.Store.updateProject(p.id, patch, projectBase(p));
      if (!rec) throw new Error('the browser storage refused the write');
      const cur = project();
      if (cur && cur.id === rec.id) {
        cur.updatedAt = rec.updatedAt;
        if (patch.thumb) cur.thumb = patch.thumb;
        cur.stats = rec.stats;
      }
      state.lastSave = t;
      state.retries = 0;
      if (state.dirtyPid === rec.id && !state.saveTimer) state.dirtyPid = null;
      result = 'saved';
      PID.bus.emit('project:saved', { time: t, id: rec.id });
      return true;
    } catch (e) {
      console.warn('[PID.History] autosave failed:', e);
      result = 'error';
      scheduleRetry();
      return false;
    } finally {
      state.saving--;
      if (!state.saving) {
        if (state.saveTimer) setSaveState('pending');
        else if (result === 'error' || state.retryTimer) setSaveState('error');
        else setSaveState(project() ? 'saved' : 'idle');
      }
    }
  }

  function scheduleRetry() {
    clearTimeout(state.retryTimer);
    const delay = RETRY_DELAYS[Math.min(state.retries, RETRY_DELAYS.length - 1)];
    state.retries++;
    state.retryTimer = setTimeout(() => { state.retryTimer = null; if (project()) save(); }, delay);
  }

  /** Save pending changes (also edits not committed yet) now. Resolves true when everything is stored. */
  function flush(opts = {}) {
    const uncommitted = !!(state.doc && state.doc.dirty && project());
    // a throttled thumbnail refresh is still waiting: write it now, or a project switch would drop it
    const staleThumb = !!state.thumbTimer && !opts.unloading && !!project();
    if (state.saveTimer || state.retryTimer || uncommitted || staleThumb) {
      // only the thumbnail is out of date: keep the project's 'updated' time (the drawing itself is already stored)
      if (staleThumb) opts = Object.assign({}, opts, { thumb: true, keepTime: !(state.saveTimer || state.retryTimer || uncommitted) });
      clearTimeout(state.saveTimer); state.saveTimer = null;
      clearTimeout(state.retryTimer); state.retryTimer = null;
      if (uncommitted && project()) state.dirtyPid = project().id;
      return save(opts).then(v => v !== false);
    }
    return state.chain.then(v => v !== false);
  }

  /** The open project is loaded again from the store: what is not saved yet is dropped, or it would replace what is there. */
  function discard() {
    for (const k of ['saveTimer', 'retryTimer', 'thumbTimer']) { clearTimeout(state[k]); state[k] = null; }
    state.dirtyPid = null;
  }

  function setSaveState(s) {
    state.saveState = s;
    renderSaveStatus();
    PID.bus.emit('history:save', { state: s, time: state.lastSave });
  }

  /** Fallback save indicator in #save-status, used only when the app shell (app.js), which renders the save state
   *  itself from 'project:saved' and History.pending, is not loaded. */
  function renderSaveStatus() {
    if (PID.App) return;
    const host = document.getElementById('save-status');
    if (!host) return;
    const s = state.saveState;
    host.className = `hx-save is-${s}`;
    host.innerHTML = '';
    host.onclick = null;
    if (!project() || s === 'idle') { host.removeAttribute('title'); return; }
    let ic = 'check', text = 'Saved', tip = state.lastSave ? `All changes saved · ${exactTime(state.lastSave)}` : 'All changes saved';
    if (s === 'pending') { ic = null; text = 'Unsaved changes'; tip = 'Changes are saved automatically'; }
    else if (s === 'saving') { ic = 'refresh'; text = 'Saving…'; tip = 'Saving to browser storage'; }
    else if (s === 'error') { ic = 'alert'; text = 'Not saved'; tip = 'Saving failed — retrying automatically. Click to retry now.'; }
    host.title = tip;
    host.appendChild(ic ? iconEl(ic, 12, s === 'saving' ? 'spin' : '') : el('span', { class: 'hx-save-dot', 'aria-hidden': 'true' }));
    host.appendChild(el('span', null, text));
    if (s === 'error') host.onclick = () => { markDirty(); flush(); };
  }

  /** Page hidden / unloading: write the latest state right away (no thumbnail, bypassing the queue so an in-flight
   *  thumbnail render cannot delay it). IndexedDB transactions started here normally complete. */
  function onPageHide() {
    const p = project();
    if (!p || !state.doc) return;
    if (!state.saveTimer && !state.retryTimer && !state.saving && !state.doc.dirty) return;
    clearTimeout(state.saveTimer); state.saveTimer = null;
    const t = now();
    PID.Store.updateProject(p.id, { doc: state.doc.toJSON(), share: PID.Share && PID.Share.record(p.id), updatedAt: t }, projectBase(p)).then(rec => {
      if (!rec) return;
      clearTimeout(state.retryTimer); state.retryTimer = null;
      state.lastSave = t;
      if (!state.saving) setSaveState('saved');
      PID.bus.emit('project:saved', { time: t, id: rec.id });
    });
  }

  /* ================================================================================================================
   * Activity log
   * ============================================================================================================== */

  function queueActivity(fn) {
    const run = state.actChain.then(fn).catch(e => { console.warn('[PID.History] activity write failed', e); return null; });
    state.actChain = run;
    return run;
  }

  /** Add an activity record for the open project: log('export', 'Exported SVG', {...}). Resolves the record. */
  function log(kind, text, data) {
    const pid = projectId();
    if (!pid) return Promise.resolve(null);
    state.lastEdit = null;
    return queueActivity(async () => {
      const rec = await PID.Store.addActivity(pid, kind, text, data);
      if (rec) afterAdd(pid);
      return rec;
    });
  }

  /** 'edit' record for a commit; identical consecutive labels within 60 s are merged (data.count). */
  function logEdit(text) {
    const pid = projectId();
    if (!pid) return;
    const t = now();
    const last = state.lastEdit;
    if (last && last.pid === pid && last.text === text && t - last.time <= COALESCE_MS) {
      last.count++;
      last.time = t;
      const count = last.count;
      queueActivity(() => {
        if (!last.record) return null;
        const rec = Object.assign({}, last.record, { time: Math.max(t, last.record.time), data: Object.assign({}, last.record.data, { count }) });
        last.record = rec;
        return PID.Store.updateActivity(rec);
      });
      return;
    }
    const entry = { pid, text, time: t, count: 1, record: null };
    state.lastEdit = entry;
    queueActivity(async () => {
      const rec = await PID.Store.addActivity(pid, 'edit', text, { count: 1 });
      entry.record = rec;
      if (rec) afterAdd(pid);
      return rec;
    });
  }

  function afterAdd(pid) {
    if (++state.addsSincePrune >= PRUNE_EVERY) {
      state.addsSincePrune = 0;
      PID.Store.pruneActivity(pid, PID.Store.limits.activityPerProject);
    }
  }

  /* ================================================================================================================
   * Automatic versions
   * ============================================================================================================== */

  /** After a commit: create an automatic version when the newest one is older than 10 minutes. */
  function noteAutoVersion() {
    if (!project()) return;
    state.editsSinceAuto++;
    if (state.autoRef === null || state.autoBusy) return; // versions of this project not loaded yet / one in progress
    if (now() - state.autoRef < AUTO_VERSION_INTERVAL) return;
    createAutoVersion('Auto-save', 'Saved automatically while editing');
  }

  /** Store the current drawing as an automatic version (pruned to the newest N). Resolves the record or null. */
  async function createAutoVersion(name, note, opts = {}) {
    const p = project();
    if (!p || !ensureBound()) return null;
    const t = now();
    state.autoRef = t;
    state.editsSinceAuto = 0;
    state.autoBusy = true;
    try {
      const docJSON = state.doc.toJSON(), seen = PID.Share && PID.Share.seen(p.id);
      const thumb = await makeThumb(docJSON);
      const rec = await PID.Store.putVersion({ projectId: p.id, name, note: note || '', auto: true, createdAt: t, doc: docJSON, thumb, seen });
      if (rec) {
        await PID.Store.pruneAutoVersions(p.id, PID.Store.limits.autoVersionsPerProject);
        if (!opts.silent) log('version', `Automatic version "${name}"`, { versionId: rec.id, auto: true });
      }
      return rec;
    } finally {
      state.autoBusy = false;
    }
  }

  /* ================================================================================================================
   * Thumbnails & document previews
   * ============================================================================================================== */

  // Previews render inside an invisible, attached host so that modules measuring text (getBBox) get real values.
  let offscreen = null;
  function offscreenHost() {
    if (offscreen && offscreen.isConnected) return offscreen;
    offscreen = document.createElement('div');
    offscreen.className = 'hx-offscreen';
    offscreen.setAttribute('aria-hidden', 'true');
    offscreen.style.cssText = 'position:fixed;left:-100000px;top:0;width:10px;height:10px;overflow:hidden;visibility:hidden;pointer-events:none;';
    (document.body || document.documentElement).appendChild(offscreen);
    return offscreen;
  }

  /** World box shown by previews: the sheet, grown to include items drawn outside it. */
  function previewBox(doc) {
    const sh = doc.sheet;
    let box = { x: 0, y: 0, w: sh.width, h: sh.height };
    let b = null;
    try { b = PID.LayerLib.visibleBounds(doc); } catch (e) { b = null; }
    if (b && !(b.x >= 0 && b.y >= 0 && b.x + b.w <= sh.width && b.y + b.h <= sh.height)) box = PID.Geom.unionBox(box, PID.Geom.expandBox(b, 10));
    return box;
  }

  /** <svg> element of a whole document (sheet frame + items, white paper): the SVG export with every layer that is shown.
   *  opts: {doc: silent Doc to reuse}. Returns {svg, doc, box} (box = world rect of the viewBox). */
  function renderDocSVG(docJSON, opts = {}) {
    const doc = opts.doc || (docJSON instanceof PID.Doc ? docJSON : new PID.Doc(docJSON, { silent: true }));
    const box = previewBox(doc);
    let svg = null;
    if (PID.Export && typeof PID.Export.buildSVG === 'function') {
      try { svg = PID.Export.buildSVG(doc.toJSON(), { area: box, background: '#ffffff', screen: true }).svg; } catch (e) {
        console.warn('[PID.History] Export.buildSVG failed, using the built-in renderer:', e);
        svg = null;
      }
    }
    if (!svg) svg = fallbackDocSVG(doc, box);
    // a <style> inside inline SVG would apply to the whole page; the font is set on the root instead
    svg.querySelectorAll('style, title, desc').forEach(n => n.remove());
    svg.setAttribute('class', 'hx-doc-svg');
    svg.setAttribute('font-family', PID.Symbols.FONT);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('viewBox', [box.x, box.y, box.w, box.h].map(v => PID.fmt(v, 2)).join(' '));
    svg.setAttribute('width', PID.fmt(box.w, 2));
    svg.setAttribute('height', PID.fmt(box.h, 2));
    return { svg, doc, box };
  }

  /** Built-in renderer used when export.js is not available: white paper, sheet frame (sheet.js) and items. */
  function fallbackDocSVG(doc, box) {
    const sh = doc.sheet;
    const svg = PID.svg('svg', { xmlns: PID.svgNS, viewBox: [box.x, box.y, box.w, box.h].map(v => PID.fmt(v, 2)).join(' ') });
    svg.appendChild(PID.svg('rect', { class: 'hx-pv-paper', x: box.x, y: box.y, width: box.w, height: box.h, fill: '#ffffff' }));
    const gs = PID.svg('g', { class: 'hx-pv-sheet' });
    const gi = PID.svg('g', { class: 'hx-pv-items' });
    svg.append(gs, gi);
    const host = offscreenHost();
    host.appendChild(svg);
    try {
      if (PID.Sheet && typeof PID.Sheet.render === 'function') {
        try { PID.Sheet.render(doc, gs, { shadow: false, export: true, paper: true, screen: true }); } catch (e) {
          console.warn('[PID.History] sheet preview failed:', e);
          gs.textContent = '';
        }
      }
      if (!gs.childNodes.length && sh.showBorder !== false) {
        // minimal sheet frame when sheet.js is not available
        gs.appendChild(PID.svg('rect', { x: 10, y: 10, width: Math.max(0, sh.width - 20), height: Math.max(0, sh.height - 20), fill: 'none', stroke: '#000000', 'stroke-width': 1.2 }));
      }
      try { PID.Render.renderStatic(doc, gi, { jumps: doc.settings.lineJumps !== 'none', screen: true }); } catch (e) { console.warn('[PID.History] preview render failed:', e); }
    } finally {
      svg.remove();
    }
    svg.querySelectorAll('.hit').forEach(n => n.remove());
    return svg;
  }

  /** Data URL of an <svg> element, for <img> previews. */
  function svgDataURL(svg) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  }

  /** Standalone SVG string of a document `width` px wide (used when PID.Export is not available). */
  function fallbackSVGString(docJSON, width = THUMB_W) {
    try {
      const { svg, box } = renderDocSVG(docJSON);
      svg.setAttribute('width', String(width));
      svg.setAttribute('height', String(Math.max(1, Math.round(width * box.h / box.w))));
      return new XMLSerializer().serializeToString(svg);
    } catch (e) {
      console.warn('[PID.History] thumbnail render failed:', e);
      return '';
    }
  }

  /** Rasterise an SVG string to a PNG data URL `width` px wide (null when the browser refuses). */
  function rasterize(svgStr, width) {
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (!done) { done = true; resolve(v); } };
      const timer = setTimeout(() => finish(null), 5000);
      try {
        const img = new Image();
        img.onload = () => {
          clearTimeout(timer);
          try {
            let w = img.naturalWidth, h = img.naturalHeight;
            if (!w || !h) {
              const m = /viewBox="[-\d.e]+[ ,]+[-\d.e]+[ ,]+([\d.e]+)[ ,]+([\d.e]+)"/.exec(svgStr);
              w = m ? +m[1] : 4; h = m ? +m[2] : 3;
            }
            const cw = Math.round(width), ch = Math.max(1, Math.round(width * h / w));
            const canvas = document.createElement('canvas');
            canvas.width = cw; canvas.height = ch;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, cw, ch);
            ctx.drawImage(img, 0, 0, cw, ch);
            finish(canvas.toDataURL('image/png'));
          } catch (e) { finish(null); } // tainted canvas etc.
        };
        img.onerror = () => { clearTimeout(timer); finish(null); };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
      } catch (e) { clearTimeout(timer); finish(null); }
    });
  }

  /** Thumbnail of a document JSON: a PNG data URL or an SVG string (whichever is smaller); '' on failure. */
  async function makeThumb(docJSON) {
    if (!docJSON) return '';
    let svg = '';
    try {
      if (PID.Export && typeof PID.Export.svgString === 'function') svg = PID.Export.svgString(docJSON, { thumbnail: true, maxWidth: THUMB_W }) || '';
    } catch (e) { console.warn('[PID.History] Export.svgString failed, using the built-in renderer:', e); svg = ''; }
    if (typeof svg !== 'string' || svg.indexOf('<svg') < 0) svg = fallbackSVGString(docJSON, THUMB_W);
    if (!svg) return '';
    const png = await rasterize(svg, THUMB_W * 1.6);
    return png && png.length < svg.length ? png : svg;
  }

  /** <img> src for a stored thumbnail (PNG data URL or SVG markup). */
  function thumbSrc(thumb) {
    if (!thumb || typeof thumb !== 'string') return '';
    if (thumb.startsWith('data:')) return thumb;
    if (thumb.indexOf('<svg') >= 0) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(thumb);
    return '';
  }
  /** White paper on grey: a thumbnail frame with the image (or a placeholder). */
  function thumbEl(thumb, cls = '', alt = '') {
    const src = thumbSrc(thumb);
    const box = el('div', { class: ['hx-paper', cls] });
    if (src) box.appendChild(el('img', { src, alt, loading: 'lazy', draggable: 'false' }));
    else box.appendChild(el('div', { class: 'hx-paper-empty', html: UI.icon('image', 20) }));
    return box;
  }
  /** Live (vector) preview of a document inside a paper frame (rendered now, shown as an <img>). */
  function docPreviewEl(docJSON, cls = '', alt = '') {
    const box = el('div', { class: ['hx-paper', 'hx-paper-live', cls] });
    try {
      box.appendChild(el('img', { src: svgDataURL(renderDocSVG(docJSON).svg), alt, draggable: 'false' }));
    } catch (e) {
      console.warn('[PID.History] preview failed:', e);
      box.appendChild(el('div', { class: 'hx-paper-empty', html: UI.icon('image', 20) }));
    }
    return box;
  }

  /* ---------------------------------------------- pan / zoom viewer ----------------------------------------- */

  /** Soft drop shadow under the white paper of a preview <svg> shown in a viewer (grey surround). */
  function addPaperShadow(svg) {
    const paper = svg.querySelector('rect.pid-background, rect.hx-pv-paper');
    if (!paper) return;
    const id = PID.uid('hxsh');
    const defs = PID.svg('defs', null, PID.svg('filter', { id, x: '-5%', y: '-5%', width: '110%', height: '110%' },
      PID.svg('feDropShadow', { dx: 0, dy: 2, stdDeviation: 4, 'flood-color': '#0f172a', 'flood-opacity': 0.22 })));
    svg.insertBefore(defs, svg.firstChild);
    paper.setAttribute('filter', `url(#${id})`);
  }

  /** Make an <svg> (whose content spans `box`) pannable / zoomable inside `host` (drag, wheel, +/−/0 keys,
   *  double-click = fit). opts: {onZoom(k), onChange(view)} where k = screen px per drawing unit and
   *  view = {cx, cy, k}. Returns {fit, zoomBy, zoomTo(box), view(), setView(view), destroy}. */
  function panZoom(svg, host, box, opts = {}) {
    if (typeof opts === 'function') opts = { onZoom: opts };
    let cx = box.x + box.w / 2, cy = box.y + box.h / 2, k = 1, fitScale = 1, fitted = false;
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    const size = () => ({ w: Math.max(1, host.clientWidth), h: Math.max(1, host.clientHeight) });
    const minK = () => Math.min(fitScale * 0.5, 0.05);
    const apply = (silent) => {
      const s = size();
      const w = s.w / k, h = s.h / k;
      svg.setAttribute('viewBox', [cx - w / 2, cy - h / 2, w, h].map(v => PID.fmt(v, 3)).join(' '));
      if (opts.onZoom) opts.onZoom(k);
      if (!silent && opts.onChange) opts.onChange({ cx, cy, k });
    };
    const fitScaleFor = b => { const s = size(); return Math.min(s.w / (b.w * 1.04), s.h / (b.h * 1.04)); };
    const fit = (silent) => {
      fitScale = fitScaleFor(box);
      k = fitScale;
      cx = box.x + box.w / 2; cy = box.y + box.h / 2;
      fitted = true;
      apply(silent === true);
    };
    const zoomAt = (factor, sx, sy) => {
      const s = size();
      const next = PID.clamp(k * factor, minK(), 16);
      if (Math.abs(next / k - 1) < 1e-6) return;
      // keep the drawing point under the cursor in place
      const wx = cx + (sx - s.w / 2) / k, wy = cy + (sy - s.h / 2) / k;
      cx = wx - (sx - s.w / 2) / next; cy = wy - (sy - s.h / 2) / next;
      k = next;
      fitted = false;
      apply();
    };
    const zoomTo = b => {
      if (!b || !(b.w >= 0) || !(b.h >= 0)) return;
      const pad = Math.max(40, Math.max(b.w, b.h) * 0.35);
      const bb = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
      k = PID.clamp(Math.min(fitScaleFor(bb), 4), minK(), 16);
      cx = b.x + b.w / 2; cy = b.y + b.h / 2;
      fitted = false;
      apply();
    };
    const onWheel = e => {
      e.preventDefault();
      const r = host.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018)), e.clientX - r.left, e.clientY - r.top);
    };
    let drag = null;
    const onDown = e => {
      if (e.button !== 0 && e.button !== 1) return;
      drag = { x: e.clientX, y: e.clientY, cx, cy };
      try { host.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      host.classList.add('grabbing');
    };
    const onMove = e => {
      if (!drag) return;
      cx = drag.cx - (e.clientX - drag.x) / k;
      cy = drag.cy - (e.clientY - drag.y) / k;
      fitted = false;
      apply();
    };
    const onUp = e => {
      if (!drag) return;
      drag = null;
      try { host.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      host.classList.remove('grabbing');
    };
    const onKey = e => {
      const s = size();
      if (e.key === '+' || e.key === '=') zoomAt(1.25, s.w / 2, s.h / 2);
      else if (e.key === '-' || e.key === '_') zoomAt(1 / 1.25, s.w / 2, s.h / 2);
      else if (e.key === '0') fit();
      else return;
      e.preventDefault();
    };
    host.tabIndex = 0;
    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onUp);
    host.addEventListener('dblclick', () => fit());
    host.addEventListener('keydown', onKey);
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      // a resized viewer keeps its centre and zoom (or stays fitted)
      ro = new ResizeObserver(() => { if (fitted) fit(true); else apply(true); });
      ro.observe(host);
    }
    return {
      fit: () => fit(),
      zoomBy: f => { const s = size(); zoomAt(f, s.w / 2, s.h / 2); },
      zoomTo,
      view: () => ({ cx, cy, k }),
      setView: v => {
        if (!v || !(v.k > 0)) return;
        cx = v.cx; cy = v.cy; k = v.k;
        fitted = false;
        apply(true);
      },
      destroy: () => { if (ro) ro.disconnect(); },
    };
  }

  /* ================================================================================================================
   * Diff (by item id)
   * ============================================================================================================== */

  const FIELD_NAMES = {
    x: 'position', y: 'position', rot: 'rotation', flipX: 'mirroring', flipY: 'mirroring', scale: 'scale', symbol: 'symbol',
    tag: 'tag', desc: 'description', showTag: 'label visibility', showDesc: 'label visibility', showLabel: 'label visibility',
    labelPos: 'label position', labelDx: 'label position', labelDy: 'label position', color: 'colour', locked: 'lock',
    points: 'route', from: 'connections', to: 'connections', lineType: 'line type', lineNo: 'line number', arrow: 'flow arrow',
    width: 'width', text: 'text', size: 'font size', bold: 'style', italic: 'style', anchor: 'alignment', box: 'frame',
    shape: 'shape', w: 'size', h: 'size', dash: 'line style', sw: 'line weight', fill: 'fill', label: 'label', kind: 'kind', title: 'title',
  };
  const PIPE_PROP_NAMES = { size: 'size', spec: 'pipe spec', fluid: 'fluid', insulation: 'insulation' };

  function itemInfo(it, doc) {
    switch (it.type) {
      case 'component': {
        const def = doc.symbolDef(it);
        const name = def && def.name ? def.name : it.symbol;
        return { label: it.tag || name, sub: it.tag ? name : 'Component', icon: def && def.instrument ? 'instrument' : def && def.equipment ? 'pump' : 'component' };
      }
      case 'pipe': {
        const lt = PID.LineTypes.get(it.lineType);
        return { label: it.lineNo || lt.name, sub: it.lineNo ? lt.name : plural(Math.max(1, (it.points || []).length - 1), 'segment'), icon: 'pipe' };
      }
      case 'text': return { label: `“${truncate(String(it.text || '').split('\n')[0], 32)}”`, sub: 'Text', icon: 'text' };
      case 'shape': return { label: it.label || `${it.shape[0].toUpperCase()}${it.shape.slice(1)}`, sub: 'Annotation shape', icon: it.shape === 'ellipse' ? 'ellipse' : it.shape === 'line' ? 'line' : 'rect' };
      case 'block': return { label: it.title || it.kind, sub: it.kind === 'equipmentTable' ? 'Equipment table' : 'Note block', icon: it.kind === 'equipmentTable' ? 'table' : 'note' };
      default: return { label: it.id, sub: it.type, icon: 'component' };
    }
  }

  function changedFields(a, b, doc) {
    const out = [];
    const add = n => { if (out.indexOf(n) < 0) out.push(n); };
    const keys = new Set(Object.keys(a).concat(Object.keys(b)));
    keys.delete('id');
    for (const k of keys) {
      if (k === 'props') {
        const pa = a.props || {}, pb = b.props || {};
        const def = b.type === 'component' ? doc.symbolDef(b) : null;
        const fieldLabel = key => {
          if (b.type === 'pipe') return PIPE_PROP_NAMES[key] || (PID.LineDataLib && PID.LineDataLib.LABELS[key] || key).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase());
          const f = def && def.fields ? def.fields.find(x => x.key === key) : null;
          return f && f.label ? String(f.label).toLowerCase() : key;
        };
        new Set(Object.keys(pa).concat(Object.keys(pb))).forEach(pk => {
          if (JSON.stringify(pa[pk]) === JSON.stringify(pb[pk])) return;
          if (b.type === 'component' && (pk === 'fn' || pk === 'loop')) add('tag');
          else add(fieldLabel(pk));
        });
        continue;
      }
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) add(FIELD_NAMES[k] || k);
    }
    return out;
  }

  const TB_NAMES = {
    company: 'company', project: 'project', title: 'title', subtitle: 'subtitle', drawingNo: 'drawing no.', rev: 'rev',
    scale: 'scale', date: 'date', sheetNo: 'sheet no.', drawnBy: 'drawn by', checkedBy: 'checked by', approvedBy: 'approved by', client: 'client',
  };
  function sheetChanges(a, b) {
    const out = [];
    if (a.size !== b.size || a.orientation !== b.orientation || (a.size === 'Custom' && (a.width !== b.width || a.height !== b.height))) {
      out.push(`Sheet size: ${a.size} ${a.orientation} → ${b.size} ${b.orientation}`);
    }
    const tbA = a.titleBlock || {}, tbB = b.titleBlock || {};
    const tb = Object.keys(Object.assign({}, tbA, tbB)).filter(k => String(tbA[k] || '') !== String(tbB[k] || ''));
    if (JSON.stringify(a.tbTemplate || null) !== JSON.stringify(b.tbTemplate || null)) out.push(`Title block template: ${b.tbTemplate ? b.tbTemplate.name : 'Standard'}`);
    if (tb.length) out.push(`Title block: ${tb.map(k => TB_NAMES[k] || k).join(', ')}`);
    const ra = a.revisions || [], rb = b.revisions || [];
    if (JSON.stringify(ra) !== JSON.stringify(rb)) {
      const added = rb.filter(r => !ra.some(x => x.rev === r.rev)).map(r => r.rev);
      const removed = ra.filter(r => !rb.some(x => x.rev === r.rev)).map(r => r.rev);
      const parts = [];
      if (added.length) parts.push(`added ${added.join(', ')}`);
      if (removed.length) parts.push(`removed ${removed.join(', ')}`);
      out.push(`Revisions: ${parts.length ? parts.join('; ') : 'edited'}`);
    }
    const flags = { showBorder: 'border', showZones: 'zones', showTitleBlock: 'title block', showLegend: 'legend', showEquipmentHeader: 'equipment header' };
    for (const k in flags) if (!!a[k] !== !!b[k]) out.push(`${flags[k][0].toUpperCase()}${flags[k].slice(1)} ${b[k] ? 'shown' : 'hidden'}`);
    if (JSON.stringify(a.abbreviations) !== JSON.stringify(b.abbreviations)) out.push('Abbreviations edited');
    if (JSON.stringify(a.notes) !== JSON.stringify(b.notes)) out.push('Notes edited');
    return out;
  }
  function settingsChanges(a, b) {
    const names = { gridSize: 'grid size', snap: 'snapping', showGrid: 'grid', lineJumps: 'line jumps', tagStart: 'tag start', defaultLineType: 'default line type', wheel: 'mouse wheel', healOnDelete: 'heal on delete' };
    const keys = Object.keys(Object.assign({}, a, b)).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    return keys.length ? [`Settings: ${keys.map(k => names[k] || k).join(', ')}`] : [];
  }

  /** Compare two document JSONs (old → new): {added, removed, modified, sheet, settings, same, A, B}. Entries:
   *  {id, type, label, sub, icon} (+ fields, before for modified items). */
  function diffDocs(oldJSON, newJSON) {
    const A = oldJSON instanceof PID.Doc ? oldJSON : new PID.Doc(oldJSON, { silent: true });
    const B = newJSON instanceof PID.Doc ? newJSON : new PID.Doc(newJSON, { silent: true });
    const ma = new Map(A.items.map(i => [i.id, i]));
    const mb = new Map(B.items.map(i => [i.id, i]));
    const entry = (it, doc) => Object.assign({ id: it.id, type: it.type }, itemInfo(it, doc));
    const added = [], removed = [], modified = [];
    for (const it of B.items) if (!ma.has(it.id)) added.push(entry(it, B));
    for (const it of A.items) if (!mb.has(it.id)) removed.push(entry(it, A));
    for (const it of B.items) {
      const o = ma.get(it.id);
      if (!o || JSON.stringify(o) === JSON.stringify(it)) continue;
      const fields = changedFields(o, it, B);
      if (fields.length) modified.push(Object.assign(entry(it, B), { fields, before: entry(o, A) }));
    }
    const sheet = sheetChanges(A.sheet, B.sheet);
    const settings = settingsChanges(A.settings, B.settings);
    return { added, removed, modified, sheet, settings, same: !added.length && !removed.length && !modified.length && !sheet.length && !settings.length, A, B };
  }

  /* ================================================================================================================
   * Versions
   * ============================================================================================================== */

  function needProject() {
    if (project()) return true;
    toast('Open or create a project first.', 'warn');
    return false;
  }

  function nextVersionName() {
    const names = new Set(state.versions.map(v => v.name));
    let n = state.versions.filter(v => !v.auto && !v.revision).length + 1;
    while (names.has(`Version ${n}`)) n++;
    return `Version ${n}`;
  }

  /** Save a named version. Without a name the 'Save version' dialog opens. Resolves the version (no doc) or null.
   *  opts: {revision, auto, silent}. */
  async function saveVersion(name, note, opts = {}) {
    if (!ensureBound() || !needProject()) return null;
    if (name === undefined || name === null) return showSaveVersionDialog();
    const p = project();
    settlePending();
    await flush();
    const docJSON = state.doc.toJSON(), seen = PID.Share && PID.Share.seen(p.id);
    const thumb = await makeThumb(docJSON);
    const rec = await PID.Store.putVersion({
      projectId: p.id, name: String(name).trim() || nextVersionName(), note: String(note || '').trim(), auto: !!opts.auto,
      revision: opts.revision || null, createdAt: now(), by: PID.Share ? PID.Share.userName() : '', doc: docJSON, thumb, seen,
    });
    if (!rec) return null;
    if (!state.versions.some(v => v.id === rec.id)) state.versions.unshift(rec); // so the next default name is right
    if (thumb && projectId() === p.id) {
      PID.Store.updateProject(p.id, { thumb });
      p.thumb = thumb;
      state.lastThumb = now();
    }
    if (!opts.silent) {
      log('version', `Saved version "${rec.name}"`, { versionId: rec.id, note: rec.note || undefined });
      toast(`Version “${rec.name}” saved`, 'success', { action: { label: 'View', onClick: () => PID.bus.emit('panel:show', 'versions') } });
    }
    return rec;
  }

  function showSaveVersionDialog() {
    const docJSON = state.doc.toJSON();
    const st = PID.Store.docStats(docJSON);
    const f = {
      name: UI.fieldControl({ key: 'name', label: 'Name', required: true, placeholder: 'e.g. Before control loop changes' }, nextVersionName()),
      note: UI.fieldControl({ key: 'note', label: 'Note', type: 'textarea', rows: 3, placeholder: 'What changed? (optional)' }, ''),
    };
    const rev = state.doc.sheet.titleBlock && state.doc.sheet.titleBlock.rev;
    const body = el('div', { class: 'hx-save-dialog' },
      el('div', { class: 'hx-save-side' },
        docPreviewEl(docJSON, 'hx-save-preview'),
        el('div', { class: 'hx-save-stats small dim' }, statsText(st), rev ? ` · Rev ${rev}` : '')),
      el('div', { class: 'stack' },
        el('div', { class: 'form-grid' }, f.name.el, f.note.el),
        el('div', { class: 'dialog-message dim' }, 'A version is a named snapshot of the whole drawing. You can preview it, compare it with later work and restore it at any time.')));
    return new Promise(resolve => {
      let result = null;
      UI.modal({
        title: 'Save version', body, width: 600, className: 'modal-form hx-save-modal',
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Save version', primary: true, icon: 'save', onClick: async () => {
              const name = String(f.name.get() || '').trim();
              if (!name) { f.name.setError('Enter a name for the version.'); f.name.control.focus(); return false; }
              result = await saveVersion(name, f.note.get());
              return true;
            },
          },
        ],
        onClose: () => resolve(result),
      });
    });
  }

  async function loadVersion(id) {
    const v = await PID.Store.getVersion(id);
    if (!v || !v.doc) { toast('That version could not be found. It may have been deleted.', 'error'); return null; }
    return v;
  }
  /** What a version holds, sheet by sheet. Which of the sheets is open does not count. */
  const drawingSig = json => {
    try {
      const d = PID.Model.migrate(json), s = d.sheets && Array.isArray(d.sheets.list) && d.sheets.list.length > 1 ? d.sheets : null;
      const sheets = s ? s.list.map(e => (e.id === s.active ? [e.name, d.items, d.sheet] : [e.name, e.items, e.sheet])) : [d.items, d.sheet];
      return JSON.stringify([sheets, d.settings]);
    } catch (e) { return ''; }
  };

  /** Restore a version (asks first unless opts.confirm === false). The current drawing is kept as an automatic
   *  version 'Before restore' and the restore itself is an undoable step. Resolves true when restored. */
  async function restoreVersion(id, opts = {}) {
    if (!ensureBound() || !needProject()) return false;
    const v = await loadVersion(id);
    if (!v) return false;
    const found = PID.Model.inspect(v.doc, v.stats && v.stats.items), damage = found.ok ? '' : found.problems.join('; ');
    if (damage && !found.items) { toast(`“${v.name}” cannot be restored: ${damage}.`, 'error', { timeout: 8000 }); return false; }
    if (drawingSig(v.doc) === drawingSig(state.doc.toJSON())) {
      if (opts.confirm !== false) toast(`The drawing already matches “${v.name}”.`, 'info');
      return false;
    }
    if (opts.confirm !== false) {
      const msg = el('div', { class: 'hx-restore-msg' },
        thumbEl(v.thumb, 'hx-restore-thumb', v.name),
        el('div', { class: 'stack' },
          damage ? el('div', { class: 'dialog-message' }, `This version is damaged: ${damage}. You get what can be read.`) : null,
          el('div', { class: 'dialog-message' }, 'Replace the current drawing with ', el('b', null, v.name), ` from ${PID.fmtDate(v.createdAt)}?`),
          el('div', { class: 'dialog-message dim' }, 'The current drawing is kept as the automatic version “Before restore”, and you can undo the restore with Ctrl+Z.')));
      const ok = await UI.confirm(msg, { title: 'Restore version', okLabel: 'Restore', width: 520 });
      if (!ok) return false;
    }
    settlePending();
    await flush();
    let rev;
    do { rev = state.doc.rev; await createAutoVersion('Before restore', `Automatic backup before restoring "${v.name}"`, { silent: true }); } while (state.doc && state.doc.rev !== rev); // eslint-disable-line no-await-in-loop -- again when a change has come in from the file meanwhile
    state.loadLabel = `Restore "${v.name}"`;
    try { state.doc.load(v.doc, 'restore'); } finally { state.loadLabel = null; }
    log('restore', `Restored version "${v.name}"`, { versionId: v.id, versionName: v.name });
    if (opts.toast !== false) toast(`Restored “${v.name}”`, 'success', { action: { label: 'Undo', onClick: () => undo() } });
    return true;
  }

  async function deleteVersion(id, opts = {}) {
    const v = state.versions.find(x => x.id === id) || await PID.Store.getVersion(id);
    if (!v) return false;
    if (opts.confirm !== false) {
      const ok = await UI.confirm(`Delete the version “${v.name}” from ${PID.fmtDate(v.createdAt)}? This cannot be undone.`, { title: 'Delete version', okLabel: 'Delete', danger: true });
      if (!ok) return false;
    }
    const done = await PID.Store.deleteVersion(id);
    if (done) {
      if (PID.Share) PID.Share.versionGone(v);
      state.versions = state.versions.filter(x => x.id !== id);
      renderVersions();
      log('version', `Deleted version "${v.name}"`, { versionId: id });
    }
    return done;
  }

  /** Rename a version / edit its note. Without `name` a dialog opens. Resolves the record or null. */
  async function renameVersion(id, name, note) {
    const v = state.versions.find(x => x.id === id) || await PID.Store.getVersion(id);
    if (!v) return null;
    let patch;
    if (name === undefined || name === null) {
      const r = await UI.form({
        title: 'Rename version', okLabel: 'Save',
        fields: [{ key: 'name', label: 'Name', required: true }, { key: 'note', label: 'Note', type: 'textarea', rows: 3 }],
        values: { name: v.name, note: v.note || '' },
      });
      if (!r) return null;
      patch = { name: String(r.name).trim(), note: String(r.note || '').trim() };
    } else {
      patch = { name: String(name).trim() || v.name };
      if (note !== undefined) patch.note = String(note || '').trim();
    }
    if (patch.name === v.name && (patch.note === undefined || patch.note === (v.note || ''))) return v;
    const rec = await PID.Store.updateVersion(id, Object.assign(patch, { edited: now() }));
    if (rec) {
      state.versions = state.versions.map(x => (x.id === id ? rec : x));
      renderVersions();
      if (rec.name !== v.name) log('version', `Renamed version "${v.name}" → "${rec.name}"`, { versionId: id });
    }
    return rec;
  }

  async function downloadVersion(id) {
    const v = await loadVersion(id);
    if (!v) return false;
    const p = project();
    const payload = {
      format: 'pid-designer', kind: 'version', app: PID.version, exportedAt: new Date().toISOString(),
      project: p ? { id: p.id, name: p.name } : null,
      version: { id: v.id, name: v.name, note: v.note, createdAt: v.createdAt, auto: v.auto, revision: v.revision },
      doc: v.doc,
    };
    UI.download(`${slug(p ? p.name : 'project')}_${slug(v.name)}.json`, JSON.stringify(payload, null, 2), 'application/json');
    log('export', `Downloaded version "${v.name}" (JSON)`, { versionId: id });
    return true;
  }

  /* ================================================================================================================
   * Revisions
   * ============================================================================================================== */

  const SKIP_REV_LETTERS = 'IOQSXZ'; // ASME Y14.35: revision letters I, O, Q, S, X and Z are not used
  /** Next revision code: 'A' → 'B', 'H' → 'J', 'Y' → 'AA', '0' → '1', 'P1' → 'P2', '' → 'A'. */
  function bumpCode(code) {
    code = String(code || '').trim();
    if (!code) return 'A';
    const num = /^(.*?)(\d+)$/.exec(code);
    if (num) return num[1] + String(parseInt(num[2], 10) + 1).padStart(num[2].length, '0');
    const let1 = /^(.*?)([A-Za-z])$/.exec(code);
    if (let1) {
      const ch = let1[2], upper = ch === ch.toUpperCase();
      let c = ch.toUpperCase().charCodeAt(0);
      do { c++; } while (c <= 90 && SKIP_REV_LETTERS.indexOf(String.fromCharCode(c)) >= 0);
      if (c > 90) { const head = let1[1] ? bumpCode(let1[1]) : 'A'; return upper ? head + 'A' : (head + 'A').toLowerCase(); }
      const next = String.fromCharCode(c);
      return let1[1] + (upper ? next : next.toLowerCase());
    }
    return code + '1';
  }
  /** Suggested code for the next revision of a sheet. */
  function nextRevisionCode(sheet) {
    const revs = sheet && Array.isArray(sheet.revisions) ? sheet.revisions : [];
    if (revs.length) return bumpCode(revs[revs.length - 1].rev);
    const tbRev = sheet && sheet.titleBlock ? String(sheet.titleBlock.rev || '').trim() : '';
    return tbRev && !/^0?$/.test(tbRev) ? bumpCode(tbRev) : 'A';
  }
  const REV_DESCRIPTIONS = ['ISSUED FOR REVIEW', 'ISSUED FOR APPROVAL', 'ISSUED FOR DESIGN', 'ISSUED FOR CONSTRUCTION',
    'REVISED AS PER COMMENTS', 'ISSUED FOR HAZOP', 'ISSUED FOR INFORMATION', 'AS BUILT'];
  function suggestDescription(revs) {
    const last = revs.length ? String(revs[revs.length - 1].description || '').toUpperCase() : '';
    if (!last) return 'ISSUED FOR REVIEW';
    if (/REVIEW|COMMENT/.test(last)) return 'ISSUED FOR APPROVAL';
    if (/APPROVAL/.test(last)) return 'ISSUED FOR CONSTRUCTION';
    if (/CONSTRUCTION/.test(last)) return 'AS BUILT';
    return 'REVISED AS PER COMMENTS';
  }

  /** Issue a drawing revision. With `values` ({rev, date, description, by, checked, approved}) no dialog is shown.
   *  Adds the revision-table row, sets the title-block rev, commits, saves a version flagged with the revision and
   *  logs a 'revision' activity. Resolves the revision row or null. */
  async function issueRevision(values) {
    if (!ensureBound() || !needProject()) return null;
    const r = values || await showRevisionDialog();
    if (!r) return null;
    const rev = {
      rev: String(r.rev || '').trim() || nextRevisionCode(state.doc.sheet), date: r.date || PID.fmtDay(now()),
      description: String(r.description || '').trim().toUpperCase(),
      by: String(r.by || '').trim(), checked: String(r.checked || '').trim(), approved: String(r.approved || '').trim(),
    };
    const revs = (state.doc.sheet.revisions || []).map(x => Object.assign({}, x));
    revs.push(rev);
    settlePending();
    state.quiet++;
    try {
      state.doc.setSheet({ revisions: revs, titleBlock: { rev: rev.rev } });
      if (r.sheetPatch && typeof r.sheetPatch === 'object') state.doc.setSheet(r.sheetPatch); // e.g. revision clouds (js/diff.js), same undo step
      state.doc.commit(`Issue revision ${rev.rev}`);
    } finally { state.quiet--; }
    const v = await saveVersion(`Rev ${rev.rev}`, rev.description, { revision: rev, silent: true });
    log('revision', `Issued revision ${rev.rev}${rev.description ? ' — ' + rev.description : ''}`, Object.assign({ versionId: v ? v.id : null }, rev));
    toast(`Revision ${rev.rev} issued`, 'success', { action: { label: 'View', onClick: () => PID.bus.emit('panel:show', 'versions') } });
    return rev;
  }

  function showRevisionDialog() {
    const sheet = state.doc.sheet;
    const revs = sheet.revisions || [];
    const tb = sheet.titleBlock || {};
    const prev = revs[revs.length - 1] || {};
    const listId = PID.uid('revdesc');
    const f = {
      rev: UI.fieldControl({ key: 'rev', label: 'Revision', required: true, half: true, hint: 'Letters skip I, O, Q, S, X and Z' }, nextRevisionCode(sheet)),
      date: UI.fieldControl({ key: 'date', label: 'Date', type: 'date', half: true }, PID.fmtDay(now())),
      description: UI.fieldControl({ key: 'description', label: 'Description', required: true }, suggestDescription(revs)),
      by: UI.fieldControl({ key: 'by', label: 'By', placeholder: 'Initials' }, prev.by || tb.drawnBy || ''),
      checked: UI.fieldControl({ key: 'checked', label: 'Checked', placeholder: 'Initials' }, prev.checked || tb.checkedBy || ''),
      approved: UI.fieldControl({ key: 'approved', label: 'Approved', placeholder: 'Initials' }, prev.approved || tb.approvedBy || ''),
    };
    f.description.control.setAttribute('list', listId);
    f.rev.control.classList.add('mono');
    f.description.control.addEventListener('blur', () => { f.description.set(String(f.description.get() || '').toUpperCase()); });
    const datalist = el('datalist', { id: listId }, REV_DESCRIPTIONS.map(d => el('option', { value: d })));
    const signoff = el('div', { class: 'hx-rev-signoff' }, f.by.el, f.checked.el, f.approved.el);
    const grid = el('div', { class: 'form-grid' }, f.rev.el, f.date.el, f.description.el, datalist);
    const table = revs.length
      ? el('div', { class: 'hx-rev-current' }, el('div', { class: 'field-label' }, 'Revision table'), revisionTable(revs, tb.rev, true))
      : el('div', { class: 'hx-rev-first small dim' }, iconEl('info', 14), 'This will be the first revision of the drawing.');
    const body = el('div', { class: 'stack loose hx-rev-dialog' },
      el('div', { class: 'dialog-message dim' }, 'Adds a row to the revision table, sets the revision in the title block and saves a version flagged with this revision.'),
      table, grid, signoff);
    return new Promise(resolve => {
      let result = null;
      UI.modal({
        title: 'Issue revision', body, width: 540, className: 'modal-form hx-rev-modal',
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Issue revision', primary: true, icon: 'git-branch', onClick: () => {
              const v = {};
              Object.keys(f).forEach(k => { v[k] = f[k].get(); f[k].setError(''); });
              let bad = null;
              const code = String(v.rev || '').trim();
              if (!code) { f.rev.setError('Enter a revision code.'); bad = bad || f.rev; }
              else if (revs.some(x => String(x.rev).trim().toLowerCase() === code.toLowerCase())) { f.rev.setError(`Revision ${code} already exists.`); bad = bad || f.rev; }
              if (!String(v.description || '').trim()) { f.description.setError('Enter a description.'); bad = bad || f.description; }
              if (bad) { bad.control.focus(); return false; }
              result = v;
              return true;
            },
          },
        ],
        onClose: () => resolve(result),
      });
    });
  }

  /** Revision table element (newest first). */
  function revisionTable(revs, currentRev, compact) {
    const people = r => [r.by && `By ${r.by}`, r.checked && `Checked ${r.checked}`, r.approved && `Approved ${r.approved}`].filter(Boolean).join(' · ');
    const rows = revs.slice().reverse().map(r => el('tr', { class: String(r.rev) === String(currentRev) ? 'current' : '', title: people(r) || null },
      el('td', { class: 'rv-code mono' }, r.rev || '—'),
      el('td', { class: 'rv-date mono' }, r.date || ''),
      el('td', { class: 'rv-desc' }, el('span', { class: 'truncate', title: r.description || '' }, r.description || '')),
      compact ? null : el('td', { class: 'rv-by mono' }, r.by || '')));
    return el('div', { class: 'hx-revtable-wrap' },
      el('table', { class: ['hx-revtable', compact ? 'compact' : ''] },
        el('thead', null, el('tr', null, el('th', { class: 'rv-code' }, 'Rev'), el('th', { class: 'rv-date' }, 'Date'),
          el('th', { class: 'rv-desc' }, 'Description'), compact ? null : el('th', { class: 'rv-by' }, 'By'))),
        el('tbody', null, rows)));
  }

  /* ================================================================================================================
   * Preview & compare dialogs
   * ============================================================================================================== */

  function viewerTools(getPz, zoomLabel) {
    const b = (ic, label, fn) => el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': label, title: label, html: UI.icon(ic, 15), onClick: () => { const pz = getPz(); if (pz) fn(pz); } });
    return el('div', { class: 'hx-viewer-tools' },
      b('zoom-out', 'Zoom out (−)', pz => pz.zoomBy(1 / 1.25)),
      zoomLabel,
      b('zoom-in', 'Zoom in (+)', pz => pz.zoomBy(1.25)),
      b('fit', 'Fit (0)', pz => pz.fit()));
  }
  const zoomText = z => `${Math.round(z * 100)}%`;
  function versionBadges(v) {
    return [
      v.revision ? el('span', { class: 'badge badge-accent', title: v.revision.description || '' }, `REV ${v.revision.rev}`) : null,
      v.auto ? el('span', { class: 'badge', title: 'Created automatically' }, 'AUTO') : null,
    ];
  }

  /** Large zoomable preview of a version. */
  async function previewVersion(id) {
    const v = await loadVersion(id);
    if (!v) return null;
    const { svg, box } = renderDocSVG(v.doc);
    addPaperShadow(svg);
    const host = el('div', { class: 'hx-viewer', 'aria-label': 'Drawing preview — drag to pan, scroll to zoom, 0 to fit' }, svg);
    const zoomLabel = el('span', { class: 'hx-zoom mono' }, '');
    let pz = null;
    const st = v.stats || PID.Store.docStats(v.doc);
    const meta = el('div', { class: 'hx-pv-meta' },
      el('span', { class: 'hx-pv-name truncate' }, v.name), versionBadges(v),
      el('span', { class: 'dim small nowrap', title: exactTime(v.createdAt) }, PID.fmtDate(v.createdAt)),
      el('span', { class: 'faint small nowrap' }, statsText(st)),
      el('span', { class: 'spacer' }),
      viewerTools(() => pz, zoomLabel));
    const body = el('div', { class: 'hx-pv-body' }, meta, v.note ? el('div', { class: 'hx-pv-note small' }, v.note) : null, host);
    const m = UI.modal({
      title: 'Version preview', body, className: 'modal-full hx-preview-modal',
      buttons: [
        { label: 'Download JSON', icon: 'download', left: true, onClick: () => { downloadVersion(id); return false; } },
        { label: 'Compare with current', icon: 'compare', left: true, onClick: () => { setTimeout(() => compareVersion(id), 0); } },
        { label: 'Close' },
        { label: 'Restore this version', primary: true, icon: 'restore', onClick: () => { setTimeout(() => restoreVersion(id), 0); } },
      ],
      onClose: () => pz && pz.destroy(),
    });
    requestAnimationFrame(() => {
      pz = panZoom(svg, host, box, { onZoom: z => { zoomLabel.textContent = zoomText(z); } });
      pz.fit();
    });
    return m;
  }

  /** Compare a version with the current drawing: side-by-side previews (linked pan / zoom) with highlighted
   *  changes, a summary and the list of added / removed / modified items. Resolves {modal, diff}. */
  async function compareVersion(id) {
    if (!ensureBound()) return null;
    const v = await loadVersion(id);
    if (!v) return null;
    const d = diffDocs(v.doc, state.doc.toJSON());
    const left = renderDocSVG(null, { doc: d.A });
    const right = renderDocSVG(null, { doc: d.B });
    addPaperShadow(left.svg);
    addPaperShadow(right.svg);
    const hl = { left: PID.svg('g', { class: 'cmp-hl' }), right: PID.svg('g', { class: 'cmp-hl' }) };
    const boxes = new Map(); // item id -> bbox (current drawing first, else the version)
    const mark = (g, doc, list, cls) => list.forEach(e => {
      const b = doc.itemBounds(e.id);
      if (!b) return;
      if (!boxes.has(e.id) || doc === d.B) boxes.set(e.id, b);
      const r = PID.Geom.expandBox(b, 6);
      g.appendChild(PID.svg('rect', { class: `cmp-box ${cls}`, 'data-id': e.id, x: r.x, y: r.y, width: Math.max(4, r.w), height: Math.max(4, r.h), rx: 4 }));
    });
    mark(hl.left, d.A, d.removed, 'removed');
    mark(hl.left, d.A, d.modified, 'modified');
    mark(hl.right, d.B, d.added, 'added');
    mark(hl.right, d.B, d.modified, 'modified');
    left.svg.appendChild(hl.left);
    right.svg.appendChild(hl.right);

    const panes = [];
    let linked = !!readPref('linkViews', true);
    const pane = (title, sub, r, badges, side) => {
      const host = el('div', { class: 'hx-viewer cmp-viewer', 'aria-label': `${title} — drag to pan, scroll to zoom` }, r.svg);
      const zl = el('span', { class: 'hx-zoom mono' }, '');
      const p = { host, r, pz: null, zl, side };
      panes.push(p);
      return el('div', { class: ['cmp-pane', side] },
        el('div', { class: 'cmp-pane-head' },
          el('span', { class: 'cmp-side-badge' }, side === 'before' ? 'Before' : 'Now'),
          el('span', { class: 'cmp-pane-title truncate', title }, title), badges || null,
          el('span', { class: 'cmp-pane-sub faint small truncate' }, sub),
          el('span', { class: 'spacer' }), viewerTools(() => p.pz, zl)),
        host);
    };
    const p = project();
    const grid = el('div', { class: 'cmp-grid' },
      pane(v.name, PID.fmtDate(v.createdAt), left, versionBadges(v), 'before'),
      pane('Current drawing', p ? p.name : '', right, null, 'after'));

    const highlightToggle = el('label', { class: 'checkbox-label small' },
      el('input', { type: 'checkbox', class: 'checkbox', checked: true, onChange: e => grid.classList.toggle('no-hl', !e.target.checked) }),
      el('span', null, 'Highlight changes'));
    const linkToggle = el('label', { class: 'checkbox-label small', title: 'Pan and zoom both drawings together' },
      el('input', {
        type: 'checkbox', class: 'checkbox', checked: linked,
        onChange: e => {
          linked = e.target.checked;
          writePref('linkViews', linked);
          if (linked && panes[0].pz && panes[1].pz) panes[1].pz.setView(panes[0].pz.view());
        },
      }),
      el('span', null, 'Link views'));
    const chip = (cls, n, text) => el('span', { class: ['cmp-chip', cls, n ? '' : 'zero'] }, el('b', null, String(n)), ` ${text}`);
    const nSheet = d.sheet.length + d.settings.length;
    const summary = el('div', { class: 'cmp-summary' },
      chip('added', d.added.length, 'added'), chip('removed', d.removed.length, 'removed'), chip('modified', d.modified.length, 'modified'),
      nSheet ? chip('sheet', nSheet, nSheet === 1 ? 'sheet / setting change' : 'sheet / setting changes') : null,
      el('span', { class: 'spacer' }), linkToggle, highlightToggle);

    let modal = null;
    const hot = (id2, on) => grid.querySelectorAll(`rect.cmp-box[data-id="${CSS.escape(id2)}"]`).forEach(r => r.classList.toggle('hot', on));
    const focusItem = id2 => {
      const b = boxes.get(id2);
      if (!b) return;
      panes.forEach(x => { if (x.pz) x.pz.zoomTo(b); });
    };
    const canShow = PID.Editor && typeof PID.Editor.select === 'function';
    const row = (e, cls, detail, showable) => el('div', {
      class: ['cmp-row', cls], tabindex: '0', title: 'Click to zoom both drawings to this item',
      onMouseenter: () => hot(e.id, true), onMouseleave: () => hot(e.id, false),
      onClick: () => focusItem(e.id),
      onKeydown: ev => { if (ev.key === 'Enter' && ev.target === ev.currentTarget) { ev.preventDefault(); ev.stopPropagation(); focusItem(e.id); } },
    },
    el('span', { class: 'cmp-row-icon', html: UI.icon(e.icon, 14) }),
    el('span', { class: 'cmp-row-label truncate', title: e.label }, e.label),
    el('span', { class: 'cmp-row-sub truncate' }, e.sub),
    el('span', { class: 'cmp-row-detail truncate', title: detail || '' }, detail || ''),
    showable && canShow
      ? el('button', {
        type: 'button', class: 'btn btn-sm btn-ghost cmp-show', title: 'Select it on the sheet',
        onClick: ev => { ev.stopPropagation(); modal.close(); showInEditor(e.id); },
      }, 'Show')
      : el('span', { class: 'cmp-show' }));
    const group = (title, list, cls, render) => (list.length ? el('div', { class: 'cmp-group' },
      el('div', { class: `cmp-group-title ${cls}` }, el('span', { class: 'cmp-dot' }), `${title}`, el('span', { class: 'faint' }, ` · ${list.length}`)), list.map(render)) : null);
    const lists = el('div', { class: 'cmp-lists' },
      d.same ? el('div', { class: 'empty-state' }, el('span', { class: 'empty-icon', html: UI.icon('check-circle', 28) }), el('div', { class: 'empty-title' }, 'No differences'),
        el('div', null, 'This version is identical to the current drawing.')) : null,
      group('Added since this version', d.added, 'added', e => row(e, 'added', 'new', true)),
      group('Removed since this version', d.removed, 'removed', e => row(e, 'removed', 'deleted', false)),
      group('Modified', d.modified, 'modified', e => row(e, 'modified', e.fields.join(', '), true)),
      nSheet ? el('div', { class: 'cmp-group' },
        el('div', { class: 'cmp-group-title sheet' }, el('span', { class: 'cmp-dot' }), 'Sheet & settings'),
        d.sheet.concat(d.settings).map(t => el('div', { class: 'cmp-row sheet' }, el('span', { class: 'cmp-row-icon', html: UI.icon('file-text', 14) }), el('span', { class: 'cmp-row-label cmp-row-wide' }, t)))) : null);

    const body = el('div', { class: 'cmp-body' }, grid, summary, lists);
    modal = UI.modal({
      title: `Compare “${v.name}” with the current drawing`, body, className: 'hx-compare-modal', width: 1280,
      buttons: [
        { label: 'Close' },
        { label: 'Restore this version', primary: true, icon: 'restore', onClick: () => { setTimeout(() => restoreVersion(id), 0); } },
      ],
      onClose: () => panes.forEach(x => x.pz && x.pz.destroy()),
    });
    requestAnimationFrame(() => {
      panes.forEach((x, i) => {
        const other = () => panes[1 - i].pz;
        x.pz = panZoom(x.r.svg, x.host, x.r.box, {
          onZoom: z => { x.zl.textContent = zoomText(z); },
          onChange: view => { if (linked && other()) other().setView(view); },
        });
      });
      panes.forEach(x => x.pz.fit());
    });
    return { modal, diff: d };
  }

  function showInEditor(id) {
    try {
      if (!PID.Editor || !state.doc || !state.doc.has(id)) return;
      PID.Editor.select([id]);
      if (PID.Commands.has('view.zoomSelection')) PID.Commands.run('view.zoomSelection');
    } catch (e) { console.warn('[PID.History] could not show the item:', e); }
  }

  /* ================================================================================================================
   * History panel (#history-panel)
   * ============================================================================================================== */

  const ui = { history: null, versions: null };

  function emptyState(ic, title, text, extra) {
    return el('div', { class: 'empty-state hx-empty' }, el('span', { class: 'empty-icon', html: UI.icon(ic, 28) }),
      el('div', { class: 'empty-title' }, title), text ? el('div', null, text) : null, extra || null);
  }

  /** Collapsible section header. */
  function sectionHead(key, title, countEl, actions) {
    const collapsed = !!readPref(`collapsed.${key}`, false);
    const toggle = el('button', {
      type: 'button', class: 'hx-toggle', 'aria-expanded': String(!collapsed),
      onClick: e => {
        const sec = e.currentTarget.closest('.hx-section');
        const c = !sec.classList.contains('collapsed');
        sec.classList.toggle('collapsed', c);
        if (sec.parentElement) sec.parentElement.classList.toggle(`${key}-collapsed`, c); // lets the other section grow
        e.currentTarget.setAttribute('aria-expanded', String(!c));
        writePref(`collapsed.${key}`, c);
      },
    }, el('span', { class: 'hx-chev', html: UI.icon('chevron-down', 12) }), el('span', { class: 'hx-title' }, title), countEl);
    return { head: el('div', { class: 'hx-head' }, toggle, el('span', { class: 'spacer' }), el('div', { class: 'hx-head-actions' }, actions)), collapsed };
  }

  function buildHistoryPanel(host) {
    host.innerHTML = '';
    host.classList.add('hx');
    const undoBtn = el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Undo', title: 'Undo (Ctrl+Z)', html: UI.icon('undo', 15), onClick: () => undo() });
    const redoBtn = el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Redo', title: 'Redo (Ctrl+Y)', html: UI.icon('redo', 15), onClick: () => redo() });
    const undoCount = el('span', { class: 'hx-count' }, '');
    const u = sectionHead('undo', 'Undo history', undoCount, [undoBtn, redoBtn]);
    const undoList = el('ol', { class: 'hx-timeline', 'aria-label': 'Undo history, newest first' });
    const undoFoot = el('div', { class: 'hx-foot' }, '');
    const undoSec = el('section', { class: ['hx-section', 'hx-undo', u.collapsed ? 'collapsed' : ''] }, u.head,
      el('div', { class: 'hx-body' }, undoList, undoFoot));

    // project activity
    const actCount = el('span', { class: 'hx-count' }, '');
    const csvBtn = el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Export activity as CSV', title: 'Export as CSV', html: UI.icon('download', 15), onClick: () => exportActivityCSV() });
    const a = sectionHead('activity', 'Project activity', actCount, csvBtn);
    const search = el('input', { type: 'search', class: 'input input-sm', placeholder: 'Search activity', 'aria-label': 'Search activity', spellcheck: 'false', value: state.act.query });
    const applySearch = PID.debounce(() => { state.act.query = search.value.trim(); loadActivity(true); }, 200);
    search.addEventListener('input', applySearch);
    search.addEventListener('keydown', e => {
      if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; applySearch(); applySearch.flush(); }
    });
    const searchBox = el('div', { class: 'input-affix hx-search' });
    searchBox.innerHTML = UI.icon('search', 13);
    searchBox.appendChild(search);
    const chips = el('div', { class: 'hx-chips', role: 'group', 'aria-label': 'Filter by kind' });
    const feed = el('div', { class: 'hx-feed', 'aria-label': 'Project activity' });
    const actSec = el('section', { class: ['hx-section', 'hx-activity', a.collapsed ? 'collapsed' : ''] }, a.head,
      el('div', { class: 'hx-body' }, el('div', { class: 'hx-tools' }, searchBox, chips), feed));
    host.append(undoSec, actSec);
    host.classList.toggle('undo-collapsed', u.collapsed);
    host.classList.toggle('activity-collapsed', a.collapsed);
    ui.history = { host, undoBtn, redoBtn, undoCount, undoList, undoFoot, actCount, feed, chips, search };
    renderChips();
    renderUndoList();
    renderActivity();
  }

  function refreshUndoButtons() {
    const h = ui.history;
    if (!h) return;
    h.undoBtn.disabled = !canUndo();
    h.redoBtn.disabled = !canRedo();
  }

  function renderUndoList() {
    const h = ui.history;
    if (!h) return;
    refreshUndoButtons();
    const steps = Math.max(0, state.entries.length - 1);
    h.undoCount.textContent = steps ? String(steps) : '';
    const frag = document.createDocumentFragment();
    const last = state.entries.length - 1;
    for (let i = last; i >= 0; i--) {
      const e = state.entries[i];
      const current = i === state.index, future = i > state.index;
      const hint = current ? 'Current state' : future ? 'Undone — click to redo up to here' : 'Click to go back to this state';
      const btn = el('button', {
        type: 'button', class: 'hx-step', 'aria-current': current ? 'step' : null, dataset: { index: String(i) },
        title: `${e.label}\n${exactTime(e.time)} · ${hint}`,
        onClick: () => { if (!current) jumpTo(i); },
      },
      el('span', { class: 'hx-node', html: UI.icon(KIND_ICON[e.kind] || 'edit', 11) }),
      el('span', { class: 'hx-label truncate' }, e.label),
      current ? el('span', { class: 'hx-now' }, 'Now') : relTime(e.time, 'hx-time'));
      frag.appendChild(el('li', { class: ['hx-entry', `k-${e.kind}`, current ? 'current' : '', future ? 'future' : '', e.base ? 'base' : '', i === last ? 'first' : ''] }, btn));
    }
    h.undoList.innerHTML = '';
    h.undoList.appendChild(frag);
    const notes = [];
    if (steps) notes.push('This session only · click a step to return to it.'); else if (!state.trimmed) notes.push('No changes yet in this session.');
    if (state.trimmed) notes.push(`${plural(state.trimmed, 'older step')} dropped to save memory.`);
    h.undoFoot.textContent = notes.join(' ');
    const cur = h.undoList.querySelector('.hx-entry.current');
    if (cur && h.undoList.scrollHeight > h.undoList.clientHeight) {
      const top = cur.offsetTop, list = h.undoList;
      if (top < list.scrollTop || top + cur.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = Math.max(0, top - 40);
    }
  }

  function renderChips() {
    const h = ui.history;
    if (!h) return;
    h.chips.innerHTML = '';
    const set = state.act.filters;
    const chip = (id, label, pressed, onClick) => el('button', { type: 'button', class: ['hx-chip', id ? `f-${id}` : ''], 'aria-pressed': String(pressed), onClick }, label);
    h.chips.appendChild(chip('', 'All', !set.size, () => { set.clear(); renderChips(); loadActivity(true); }));
    ACT_FILTERS.forEach(f => h.chips.appendChild(chip(f.id, f.label, set.has(f.id), () => {
      if (set.has(f.id)) set.delete(f.id); else set.add(f.id);
      renderChips();
      loadActivity(true);
    })));
  }

  function activityMatches(r) {
    const kinds = activeKinds();
    if (kinds.length && kinds.indexOf(r.kind) < 0) return false;
    const q = state.act.query.toLowerCase();
    if (q && String(r.text || '').toLowerCase().indexOf(q) < 0 && String(r.kind).indexOf(q) < 0) return false;
    return true;
  }

  function renderActivity() {
    const h = ui.history;
    if (!h) return;
    const A = state.act;
    const feed = h.feed;
    const keepScroll = feed.scrollTop;
    feed.innerHTML = '';
    h.actCount.textContent = A.total ? A.total.toLocaleString() : '';
    if (!project()) {
      feed.appendChild(emptyState('history', 'No project open', 'Open or create a project to see its activity.'));
      return;
    }
    if (!A.records.length) {
      if (A.loading) feed.appendChild(el('div', { class: 'hx-loading' }, iconEl('refresh', 13, 'spin'), 'Loading activity…'));
      else if (A.filters.size || A.query) feed.appendChild(emptyState('search', 'No matching activity', 'Try another search or filter.'));
      else feed.appendChild(emptyState('history', 'No activity yet', 'Edits, versions, revisions, imports and exports of this project are recorded here — across sessions.'));
      return;
    }
    let day = null, list = null;
    for (const r of A.records) {
      const d = PID.fmtDay(r.time);
      if (d !== day) {
        day = d;
        list = el('div', { class: 'hx-day-list', role: 'list' });
        feed.appendChild(el('div', { class: 'hx-day' },
          el('div', { class: 'hx-day-head' }, el('span', null, dayLabel(r.time)), el('span', { class: 'hx-day-date' }, d)), list));
      }
      list.appendChild(activityRow(r));
    }
    if (A.more || A.loading) {
      feed.appendChild(el('button', {
        type: 'button', class: 'btn btn-sm hx-more', disabled: A.loading, onClick: () => loadActivity(false),
      }, A.loading ? 'Loading…' : 'Load more'));
    } else if (A.records.length > 12) {
      feed.appendChild(el('div', { class: 'hx-end' }, 'Beginning of the activity log'));
    }
    feed.scrollTop = keepScroll;
  }

  function activityRow(r) {
    const k = ACT_KINDS[r.kind] || { icon: 'info', label: r.kind };
    const ic = r.kind === 'edit' ? (KIND_ICON[kindOf(r.text)] || 'edit') : k.icon;
    const count = r.data && r.data.count > 1 ? r.data.count : 0;
    const vid = r.data && r.data.versionId;
    const linked = !!(vid && state.versions.some(v => v.id === vid));
    const tip = `${k.label} · ${exactTime(r.time)}${count ? ` · ${count} times` : ''}${linked ? '\nClick to preview the version' : ''}`;
    const children = [
      el('span', { class: 'hx-act-icon', html: UI.icon(ic, 12) }),
      el('span', { class: 'hx-act-text' }, r.text || k.label, count ? el('span', { class: 'hx-act-count' }, `×${count}`) : null),
      el('span', { class: 'hx-act-time mono' }, timeHM(r.time)),
    ];
    if (linked) return el('button', { type: 'button', class: ['hx-act', `ak-${r.kind}`, 'linked'], role: 'listitem', title: tip, onClick: () => previewVersion(vid) }, children);
    return el('div', { class: ['hx-act', `ak-${r.kind}`], role: 'listitem', title: tip }, children);
  }

  /** (Re)load the activity feed of the open project. reset=false appends the next older page. */
  async function loadActivity(reset = true) {
    const A = state.act;
    const pid = projectId();
    if (!pid) { A.pid = null; A.records = []; A.more = false; A.total = 0; renderActivity(); return; }
    if (reset || A.pid !== pid) { A.records = []; A.pid = pid; A.more = false; }
    const token = ++A.token;
    A.loading = true;
    renderActivity();
    const before = A.records.length ? A.records[A.records.length - 1].time : undefined;
    const kinds = activeKinds();
    const [page, total] = await Promise.all([
      PID.Store.listActivity(pid, { limit: ACTIVITY_PAGE, before, kinds: kinds.length ? kinds : undefined, query: A.query || undefined }),
      PID.Store.countActivity(pid),
    ]);
    if (token !== A.token || projectId() !== pid) return; // superseded
    A.loading = false;
    A.total = total;
    mergeActivity(page);
    A.more = page.length >= ACTIVITY_PAGE;
    renderActivity();
  }
  function mergeActivity(records) {
    const byId = new Map(state.act.records.map(r => [r.id, r]));
    records.forEach(r => byId.set(r.id, r));
    state.act.records = Array.from(byId.values()).sort((a, b) => b.time - a.time || String(b.id).localeCompare(String(a.id)));
  }

  function onActivityChange(e) {
    if (!e || !project()) return;
    if (e.projectId && e.projectId !== projectId()) return;
    if (e.remote || e.op === 'clear' || e.op === 'prune' || !e.record) { scheduleActivityReload(); return; }
    if (e.op === 'add' || e.op === 'update') {
      if (e.op === 'add') state.act.total++;
      if (activityMatches(e.record)) mergeActivity([e.record]);
      scheduleActivityRender();
    }
  }
  const scheduleActivityReload = PID.debounce(() => loadActivity(true), 150);
  const scheduleActivityRender = PID.debounce(() => renderActivity(), 30);

  /** Download the activity log (current filter and search) as CSV. */
  async function exportActivityCSV() {
    const p = project();
    if (!p) return false;
    const kinds = activeKinds();
    const rows = await PID.Store.listActivity(p.id, { limit: 1e6, kinds: kinds.length ? kinds : undefined, query: state.act.query || undefined });
    const esc = v => { const s = String(v === undefined || v === null ? '' : v); return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [['Time', 'Kind', 'Description', 'Count', 'Details'].join(',')];
    rows.slice().reverse().forEach(r => {
      const data = Object.assign({}, r.data || {});
      const count = data.count || 1;
      delete data.count;
      const details = Object.keys(data).length ? JSON.stringify(data) : '';
      lines.push([exactTime(r.time), (ACT_KINDS[r.kind] || { label: r.kind }).label, r.text, count, details].map(esc).join(','));
    });
    // UTF-8 byte order mark so that spreadsheet apps detect the encoding
    UI.download(`${slug(p.name)}_activity.csv`, '﻿' + lines.join('\r\n') + '\r\n', 'text/csv');
    log('export', `Exported the activity log (${plural(rows.length, 'record')}, CSV)`, { format: 'csv', records: rows.length });
    return true;
  }

  /* ================================================================================================================
   * Versions panel (#versions-panel)
   * ============================================================================================================== */

  function buildVersionsPanel(host) {
    host.innerHTML = '';
    host.classList.add('vx');
    const saveBtn = el('button', { type: 'button', class: 'btn btn-sm btn-primary', title: 'Save a named version (Ctrl+S)', onClick: () => saveVersion() },
      el('span', { class: 'btn-icon', html: UI.icon('save', 14) }), 'Save version');
    const revBtn = el('button', { type: 'button', class: 'btn btn-sm', title: 'Issue a drawing revision', onClick: () => issueRevision() },
      el('span', { class: 'btn-icon', html: UI.icon('git-branch', 14) }), 'Issue revision');
    const showAuto = el('input', {
      type: 'checkbox', class: 'checkbox', checked: !!readPref('showAuto', true),
      onChange: e => { writePref('showAuto', e.target.checked); renderVersions(); },
    });
    const revs = el('section', { class: 'vx-revs' });
    const list = el('div', { class: 'vx-list', role: 'list', 'aria-label': 'Versions, newest first' });
    const count = el('span', { class: 'hx-count' }, '');
    const scroller = el('div', { class: 'vx-scroll' },
      revs,
      el('div', { class: 'vx-list-head' }, el('span', { class: 'hx-title' }, 'Versions'), count, el('span', { class: 'spacer' }),
        el('label', { class: 'checkbox-label small vx-auto-toggle' }, showAuto, el('span', null, 'Show auto-saves'))),
      list);
    host.append(el('div', { class: 'vx-toolbar' }, saveBtn, revBtn), scroller);
    ui.versions = { host, list, revs, showAuto, count, saveBtn, revBtn };
    renderRevisions();
    renderVersions();
  }

  function renderRevisions() {
    const v = ui.versions;
    if (!v) return;
    v.revs.innerHTML = '';
    v.revs.hidden = !(state.doc && project());
    if (v.revs.hidden) return;
    const sheet = state.doc.sheet;
    const revs = sheet.revisions || [];
    const cur = sheet.titleBlock ? String(sheet.titleBlock.rev || '') : '';
    v.revs.appendChild(el('div', { class: 'vx-revs-head' },
      el('span', { class: 'hx-title' }, 'Revisions'),
      revs.length ? el('span', { class: 'hx-count' }, String(revs.length)) : null,
      el('span', { class: 'spacer' }),
      cur ? el('span', { class: 'badge badge-accent', title: 'Revision shown in the title block' }, `Current: Rev ${cur}`) : null));
    if (!revs.length) {
      v.revs.appendChild(el('div', { class: 'vx-revs-empty' }, 'No revisions issued yet. ',
        el('button', { type: 'button', class: 'hx-link', onClick: () => issueRevision() }, 'Issue the first revision'), ' to fill the revision table of the title block.'));
      return;
    }
    v.revs.appendChild(revisionTable(revs, cur, false));
  }
  const scheduleRevisionsRefresh = PID.debounce(() => renderRevisions(), 60);

  async function loadVersions() {
    const pid = projectId();
    if (!pid) { state.versions = []; state.versionsPid = null; renderVersions(); return; }
    const list = await PID.Store.listVersions(pid);
    if (projectId() !== pid) return;
    state.versions = list;
    state.versionsPid = pid;
    if (state.autoRef === null) {
      const auto = list.find(x => x.auto);
      const p = project();
      state.autoRef = auto ? auto.createdAt : (p && p.createdAt) || now();
    }
    renderVersions();
    renderActivity(); // version links in the activity feed
  }
  const scheduleVersionsReload = PID.debounce(() => loadVersions(), 80);

  function renderVersions() {
    const v = ui.versions;
    if (!v) return;
    const hasProject = !!project();
    v.saveBtn.disabled = !hasProject;
    v.revBtn.disabled = !hasProject;
    v.list.innerHTML = '';
    if (!hasProject) {
      v.count.textContent = '';
      v.list.appendChild(emptyState('git-branch', 'No project open', 'Open or create a project to manage its versions.'));
      return;
    }
    const showAuto = v.showAuto.checked;
    const all = state.versions;
    const named = all.filter(x => !x.auto);
    const shown = showAuto ? all : named;
    const autoCount = all.length - named.length;
    v.count.textContent = all.length ? String(all.length) : '';
    if (!shown.length) {
      v.list.appendChild(all.length
        ? emptyState('eye-off', 'Only automatic versions', `${plural(autoCount, 'automatic version')} hidden.`,
          el('button', { type: 'button', class: 'btn btn-sm', onClick: () => { v.showAuto.checked = true; writePref('showAuto', true); renderVersions(); } }, 'Show auto-saves'))
        : emptyState('git-branch', 'No versions yet',
          'A version is a named snapshot of the whole drawing. Save one before larger changes — you can preview, compare and restore it at any time. Automatic versions are added every 10 minutes while you edit.',
          el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => saveVersion() }, el('span', { class: 'btn-icon', html: UI.icon('save', 14) }), 'Save the first version')));
      return;
    }
    const frag = document.createDocumentFragment();
    shown.forEach(x => frag.appendChild(versionCard(x)));
    if (!showAuto && autoCount) frag.appendChild(el('div', { class: 'vx-hidden-note' }, `${plural(autoCount, 'automatic version')} hidden`));
    v.list.appendChild(frag);
  }

  function versionCard(x) {
    const more = el('button', {
      type: 'button', class: 'icon-btn sm', 'aria-label': 'More actions', title: 'More actions', html: UI.icon('more', 15),
      onClick: e => UI.dropdown(e.currentTarget, [
        { label: 'Preview', icon: 'eye', onClick: () => previewVersion(x.id) },
        { label: 'Compare with current', icon: 'compare', onClick: () => compareVersion(x.id) },
        ...(PID.Diff && PID.Diff.start ? [{ label: 'Show changes on the sheet', icon: 'diff', onClick: () => PID.Diff.start({ base: { kind: 'version', id: x.id } }) }] : []), // js/diff.js
        '-',
        { label: 'Rename / edit note…', icon: 'edit', onClick: () => renameVersion(x.id) },
        { label: 'Download JSON', icon: 'download', onClick: () => downloadVersion(x.id) },
        '-',
        { label: 'Delete version…', icon: 'trash', danger: true, onClick: () => deleteVersion(x.id) },
      ], { align: 'right' }),
    });
    const thumb = el('button', { type: 'button', class: 'vx-thumb', 'aria-label': `Preview ${x.name}`, title: 'Preview', onClick: () => previewVersion(x.id) }, thumbEl(x.thumb, '', x.name));
    return el('article', { class: ['vx-card', x.auto ? 'auto' : '', x.revision ? 'rev' : ''], role: 'listitem', dataset: { id: x.id } },
      thumb,
      el('div', { class: 'vx-main' },
        el('div', { class: 'vx-name-row' }, el('span', { class: 'vx-name truncate', title: x.name }, x.name), versionBadges(x)),
        x.note ? el('div', { class: 'vx-note', title: x.note }, x.note) : null,
        el('div', { class: 'vx-meta' }, relTime(x.createdAt), x.stats ? el('span', { class: 'vx-stats' }, ` · ${statsText(x.stats)}`) : null),
        el('div', { class: 'vx-actions' },
          el('button', { type: 'button', class: 'btn btn-sm', title: 'Restore this version', onClick: () => restoreVersion(x.id) }, el('span', { class: 'btn-icon', html: UI.icon('restore', 13) }), 'Restore'),
          el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Preview', title: 'Preview', html: UI.icon('eye', 15), onClick: () => previewVersion(x.id) }),
          el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Compare with current', title: 'Compare with current', html: UI.icon('compare', 15), onClick: () => compareVersion(x.id) }),
          el('span', { class: 'spacer' }),
          more)));
  }

  /* ================================================================================================================
   * Project lifecycle
   * ============================================================================================================== */

  function onProjectOpened() {
    const p = project();
    clearTimeout(state.thumbTimer); state.thumbTimer = null;
    state.autoRef = null;
    state.editsSinceAuto = 0;
    state.lastEdit = null;
    state.addsSincePrune = 0;
    state.lastThumb = p && p.thumb ? now() : 0; // a project without a thumbnail gets one with the first save
    state.lastSave = (p && p.updatedAt) || 0;
    state.versions = [];
    state.act.records = []; state.act.total = 0; state.act.more = false;
    setSaveState(p ? 'saved' : 'idle');
    loadVersions();
    loadActivity(true);
    renderRevisions();
    if (p) PID.Store.pruneActivity(p.id, PID.Store.limits.activityPerProject);
  }

  /* ================================================================================================================
   * Commands & init
   * ============================================================================================================== */

  function registerCommands() {
    const C = PID.Commands;
    C.register('edit.undo', { label: 'Undo', icon: 'undo', group: 'edit', shortcut: 'Ctrl+Z', run: () => undo(), enabled: () => canUndo() });
    C.register('edit.redo', { label: 'Redo', icon: 'redo', group: 'edit', shortcut: ['Ctrl+Y', 'Ctrl+Shift+Z'], run: () => redo(), enabled: () => canRedo() });
    C.register('file.saveVersion', { label: 'Save version…', icon: 'save', group: 'file', shortcut: 'Ctrl+S', run: () => saveVersion(), enabled: () => !!project() });
    C.register('history.issueRevision', { label: 'Issue revision…', icon: 'git-branch', group: 'history', run: () => issueRevision(), enabled: () => !!project() });
    updateCommandLabels();
  }

  function init() {
    if (state.inited) return History;
    state.inited = true;
    ensureBound();
    registerCommands();
    const hp = document.getElementById('history-panel');
    const vp = document.getElementById('versions-panel');
    if (hp) buildHistoryPanel(hp);
    if (vp) buildVersionsPanel(vp);
    renderSaveStatus();

    PID.bus.on('history:change', () => renderUndoList());
    PID.bus.on('project:opened', () => onProjectOpened());
    PID.bus.on('project:renamed', () => { renderVersions(); renderActivity(); });
    PID.bus.on('versions:change', e => {
      if (!e || !e.projectId || e.projectId === projectId()) scheduleVersionsReload();
    });
    PID.bus.on('activity:change', onActivityChange);

    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') onPageHide(); });
    window.addEventListener('pagehide', onPageHide);
    setInterval(() => {
      if (ui.history) refreshRelTimes(ui.history.host);
      if (ui.versions) refreshRelTimes(ui.versions.host);
    }, 30000);
    return History;
  }

  /* ================================================================================================================
   * Public API
   * ============================================================================================================== */

  const History = {
    MAX_ENTRIES, AUTO_VERSION_INTERVAL, SAVE_DELAY, THUMB_INTERVAL,
    init,
    bind,
    undo, redo, canUndo, canRedo, entries, jumpTo, rebase,
    /** Reset the undo stack to the current document state (base entry `label`). */
    reset: label => resetStack(label),
    /** Label for the base entry of the next 'open' load (e.g. 'New project'). */
    setBaseLabel: label => { state.baseLabel = label || null; },
    flush, discard,
    save,
    log,
    /** Run fn() with commits not creating 'edit' activity records (the caller logs its own record). */
    withoutActivity(fn) { state.quiet++; try { return fn(); } finally { state.quiet--; } },
    saveVersion, restoreVersion, compareVersion, previewVersion, deleteVersion, renameVersion, downloadVersion,
    issueRevision, nextRevisionCode, bumpRevision: bumpCode,
    createAutoVersion,
    diff: diffDocs,
    makeThumb, thumbSrc, thumbEl, docPreviewEl, renderDocSVG, panZoom,
    kindOf,
    exportActivityCSV,
    saveState: () => ({ state: state.saveState, time: state.lastSave, pending: History.pending }),
    versions: () => state.versions.slice(),
    activity: () => state.act.records.slice(),
    reloadActivity: () => loadActivity(true),
    reloadVersions: () => loadVersions(),
    /** Inject a clock (tests): fn() -> ms. Also drives PID.Store timestamps. Pass null to restore Date.now. */
    setClock(fn) {
      clock = typeof fn === 'function' ? fn : () => Date.now();
      if (PID.Store) PID.Store.now = clock;
    },
    _state: state,
  };
  Object.defineProperty(History, 'pending', { get: () => !!state.saveTimer || !!state.retryTimer || state.saving > 0, enumerable: true });
  Object.defineProperty(History, 'index', { get: () => state.index, enumerable: true });

  PID.History = History;
})(window.PID);
