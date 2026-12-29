/* P&ID Designer — filelink.js: PID.FileLink (save a project to a real file on disk, ROADMAP F6)
 *
 * File ▸ Save to file… (Ctrl+Shift+S) links the open project to a .pid.json file the user picks — on the desktop, in a
 * OneDrive / SharePoint / Git folder — and from then on every change is also written to that file (about a second
 * after it is made). File ▸ Open file… opens a .pid.json as a new project and links it the same way. The browser
 * store stays the working copy (versions, activity, undo); the file holds the current drawing in the normal project
 * file format, so File ▸ Import and other computers can open it.
 *
 * Several computers can use one file in a shared folder. Before every write, every few seconds and when the window gets
 * the focus, the file is checked. When another computer has written it, its changes are merged into the drawing first
 * (js/share.js), so nobody writes over the work of somebody else. After writing, the beginning of the file is read again: if
 * somebody else was faster in that moment, the state in it is theirs and is taken over next. Opening a file that belongs to a
 * project in this browser opens that project instead of making another one. (The browser could tell when the file changes,
 * but on Windows nobody can rename or delete a folder while something in it is being watched.)
 * A write that fails is tried again, the longer it goes on the more rarely. Another tab of this browser with the same project
 * saves to the same file: the tabs tell each other when that changes.
 *
 * Uses the File System Access API (Chrome, Edge). Other browsers fall back to downloading the project file.
 * Links survive a reload: the file handle is kept in IndexedDB 'pid-filelinks', with the one of the projects folder
 * (js/folder.js) under the name '*folder'. The browser asks again for permission after a restart; until it is given, writing
 * is paused, the save indicator says so and a toast offers "Reconnect". For a file in the projects folder it is asked for the
 * whole folder.
 * Public API: PID.FileLink = { init, supported(), status(), saveToFile(), openFile(), openHandle(h), link(h, id), unlink(),
 *   reconnect(), repair(), writeNow(), sync(), pending(), finish(), links(), linkOf(id), showShare() }; the rest is for
 *   js/folder.js.
 * Bus: 'filelink:change' {state, fileName, projectId}; 'filelink:written' {fileName, size}; 'filelink:progress'.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI, C = PID.Commands;
  const DB = 'pid-filelinks', STORE = 'handles';
  const FOLDER = '*folder', WRITE_DELAY = 1200, GAP = 3000, POLL = 5000, RETRY = 1500, TYPING = 60000, CLICKED = 5000, LEAVE = 8000;
  const AGAIN = [5000, 15000, 30000, 60000]; // until a write that failed is tried again
  const TYPES = [{ description: 'P&ID Designer project', accept: { 'application/json': ['.pid.json', '.json'] } }];

  // seq counts what the open project is linked to: whatever waits looks at it before it goes on, so that a write to one file never counts for another
  const NEW = { handle: null, projectId: null, root: null, path: null, was: '', inside: false, lastWrite: 0, stamp: '', badReads: 0, force: false, dropped: false, fails: 0, error: '', edits: 1, done: 0 };
  const st = Object.assign({ state: 'none', writing: null, again: false, toast: null, typing: null, typed: 0, focused: 0, pressed: 0, retry: 0, opening: false, seq: 0 }, NEW);
  const project = () => (PID.app && PID.app.project) || null;
  const supported = () => typeof window.showSaveFilePicker === 'function' && typeof window.showOpenFilePicker === 'function';
  const toast = (msg, type, opts) => UI.toast(msg, Object.assign({ type: type || 'info' }, opts || {}));

  /* ---------------------------------------------- handle store ---------------------------------------------- */

  function idb() {
    return new Promise(resolve => {
      try {
        const rq = indexedDB.open(DB, 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore(STORE, { keyPath: 'projectId' });
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  }
  async function tx(mode, fn) {
    const db = await idb();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const t = db.transaction(STORE, mode);
        const rq = fn(t.objectStore(STORE));
        t.oncomplete = () => { db.close(); resolve(rq ? rq.result : true); };
        t.onerror = t.onabort = () => { db.close(); resolve(null); };
      } catch (e) { db.close(); resolve(null); } // e.g. DataCloneError for a handle that cannot be stored
    });
  }
  const mem = new Map(); // links that cannot be stored: they hold until this page is closed
  let tabs = null;       // to the other tabs of this browser: {projectId} its link has changed
  const tell = projectId => { try { if (tabs) tabs.postMessage({ projectId }); } catch (e) { /* the others see it when they are loaded again */ } };
  /** more: {path} the file is in the projects folder, at this place; {was} it is still in the folder of this name, which was the
   *  projects folder before; {off: true} without a handle: it shall not get one there. */
  async function saveLink(projectId, handle, more) {
    const rec = Object.assign({ projectId, handle, name: handle ? handle.name : '', time: Date.now() }, more);
    if (await tx('readwrite', s => s.put(rec)) === null) mem.set(projectId, rec); else mem.delete(projectId);
    tell(projectId);
  }
  const loadLink = async projectId => mem.get(projectId) || tx('readonly', s => s.get(projectId));
  async function dropLink(projectId) { mem.delete(projectId); await tx('readwrite', s => s.delete(projectId)); tell(projectId); }
  /** What is known about the files of all projects, also of those that shall have none: [{projectId, handle, name, path, was, off}]. */
  const allLinks = async () => Array.from(mem.values()).concat(((await tx('readonly', s => s.getAll())) || []).filter(l => !mem.has(l.projectId))).filter(l => l.projectId !== FOLDER && !(st.handle && l.projectId === st.projectId)).concat(here() || []);
  /** All projects that are saved to a file. */
  const links = async () => (await allLinks()).filter(l => l.handle);
  const linkOf = async id => { const l = here(); if (l && l.projectId === id) return l; const r = await loadLink(id); return r && r.handle ? r : null; };
  const here = () => (st.handle ? { projectId: st.projectId, handle: st.handle, name: st.handle.name, path: st.path, was: st.was } : null);

  /* ---------------------------------------------- state ------------------------------------------------------ */

  function setState(state) {
    st.state = state;
    if (st.toast && state !== 'paused') { st.toast.close(); st.toast = null; }
    PID.bus.emit('filelink:change', { state, fileName: st.handle ? st.handle.name : null, projectId: st.projectId });
  }

  /** error = why the last write has failed (it is tried again); text = how it stands, for windows. */
  function status() {
    const paused = st.state === 'paused', active = st.state === 'active', why = paused ? WHY[st.why][0](nameOf()) : '', error = active ? st.error : '';
    const text = paused ? why : !active ? '' : error ? `"${nameOf()}" — could not be written (${error}). It is tried again.` : pending() ? `"${nameOf()}" — your last changes are being written` : `"${nameOf()}" — up to date with this drawing`;
    return { supported: supported(), state: st.state, fileName: st.handle ? st.handle.name : null, projectId: st.projectId, lastWrite: st.lastWrite, why, error, text };
  }
  const nameOf = () => (st.handle ? st.handle.name : 'the file');

  /** ask: only in a click. */
  async function permission(handle, ask) {
    if (!handle || typeof handle.queryPermission !== 'function') return 'granted';
    try {
      let p = await handle.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted' && ask && typeof handle.requestPermission === 'function') p = await handle.requestPermission({ mode: 'readwrite' });
      return p;
    } catch (e) { return 'denied'; }
  }
  /** The same for the file of the open project. One in the projects folder is taken out of the folder, so that what is allowed
   *  for the folder counts for it, and one click is enough for all projects. */
  async function allowed(ask) {
    const { root, path } = st;
    if (!root) return permission(st.handle, ask);
    const p = await permission(root, ask);
    if (p !== 'granted' || st.inside) return p;
    let h = null;
    try {
      let dir = root;
      for (const n of path.slice(0, -1)) dir = await dir.getDirectoryHandle(n); // eslint-disable-line no-await-in-loop
      h = await dir.getFileHandle(path[path.length - 1]);
    } catch (e) { h = null; } // it is not there: said when it is read
    if (st.path === path) { st.inside = true; if (h) st.handle = h; }
    return p;
  }

  const WHY = {
    permission: [n => `Changes are not being written to "${n}" until you allow it again. They are still saved in this browser.`, 'Reconnect'],
    later: [n => `Nothing is written to "${n}" until you have chosen what to keep. Your changes are saved in this browser.`, 'Choose now'],
    damaged: [n => `"${n}" cannot be read, so nothing is written to it. Your changes are saved in this browser. When the file is all right again, for example after the folder has been synchronized, reconnect. To replace it with your drawing, choose it again with File ▸ Save to file….`, 'Reconnect'],
    foreign: [n => `"${n}" now holds another project, so nothing is written to it. Your changes are saved in this browser. Choose another file for this project.`, 'Save to file…', () => saveToFile()],
    newer: [n => `"${n}" was written by a newer version of P&ID Designer. Nothing is written to it until this one is updated too. Your changes are saved in this browser.`, 'Reconnect'],
    gone: [n => `"${n}" is no longer there. Your changes are saved in this browser. Put the file back and reconnect, or use File ▸ Save to file… again.`, 'Reconnect'],
    folder: [() => `This project is not being saved in the folder "${PID.Folder.dir ? PID.Folder.dir.name : ''}" until you allow it again. It is still saved in this browser.`, 'Reconnect', () => PID.Folder.allow()],
  };
  function pause(why = 'permission') {
    if (st.toast && st.why !== why) { st.toast.close(); st.toast = null; }
    st.why = why;
    setState('paused');
    if (st.toast) return;
    const [text, label, act] = WHY[why];
    st.toast = toast(text(nameOf()), 'warn', { timeout: 0, action: { label, onClick: () => { st.toast = null; (act || reconnect)(); } } });
  }
  /** What the button of the message does (the save indicator does the same). */
  const repair = () => (st.state === 'paused' ? (WHY[st.why][2] || reconnect)() : false);

  async function reconnect() {
    if (!st.handle) return false;
    if (await allowed(true) !== 'granted') { pause(); return false; }
    Object.assign(st, { badReads: 0, fails: 0, error: '' });
    setState('active');
    await writeNow();
    return st.state === 'active';
  }

  /* ---------------------------------------------- writing ---------------------------------------------------- */

  /** A project file: of the open project, or of the one given with its drawing. */
  function payload(rec, json) {
    const p = rec || project() || {};
    return {
      format: (PID.Export && PID.Export.FORMAT) || 'pid-designer-project',
      version: (PID.Export && PID.Export.FORMAT_VERSION) || 1,
      app: PID.version || '1.0.0',
      exportedAt: new Date().toISOString(),
      project: { name: p.name || 'Untitled project', description: p.description || '', createdAt: p.createdAt || null, updatedAt: rec ? p.updatedAt : Date.now() },
      sync: null, // stands before the drawing, so that the beginning of the file tells whose state it is
      doc: json || PID.app.doc.toJSON(),
    };
  }

  /** Not a moment to change the drawing under the user's hands: something is half done, a window, a menu or a list is open, or a
   *  field has just been clicked. (A line that is being drawn goes on after a change, js/pipes.js.) */
  function busy() {
    leaveField();
    return inHand() || (!st.leaving && (windowOpen() || UI.isMenuOpen() || listOpen() || Date.now() - st.focused < CLICKED));
  }
  const inHand = () => { const E = PID.Editor; return PID.app.doc.dirty || !!(E && (E.dragging || E.editing)) || !!st.typing || Date.now() - st.pressed < TYPING; };
  /** The windows that show the drawing anew after a change (live: edit table, documents) may stay open. */
  const windowOpen = () => { const m = UI.topModal(); return !!m && !m.live; };
  const listOpen = () => { try { return !!document.querySelector('select:open, input:open'); } catch (e) { return false; } }; // a browser that does not know :open
  /** A value that somebody has typed and left alone is entered. The keys that come later still belong to the field: without the
   *  focus the next Backspace would delete the selected item. */
  function leaveField() {
    const f = document.activeElement, E = PID.Editor;
    if (st.typing && (st.typing !== f || !f.isConnected)) st.typing = null;
    if (!st.typing && (PID.app.doc.dirty || (E && E.editing)) && f && f.matches('input, textarea, select')) { st.typing = f; st.typed = Date.now(); } // a number stepped with the arrow keys, or a field on the drawing in which nothing was typed
    if (!st.typing || (!st.leaving && (Date.now() - st.typed <= TYPING || windowOpen()))) return;
    f.blur();
    st.typing = null;
    // the fields on the drawing close a moment later
    setTimeout(() => { if (!f.isConnected) { if (E && !UI.topModal()) E.clearSelection(); } else if (document.activeElement === document.body) { f.focus({ preventScroll: true }); st.focused = 0; } }, 0);
  }
  const stampOf = f => `${f.lastModified} ${f.size}`;
  function later(ms = RETRY) { clearTimeout(st.retry); st.retry = setTimeout(() => { if (st.state === 'active') writeNow(); }, ms); return false; }

  /** Take over what another computer has written to the file. Resolves true when the file may be written. */
  async function readBack() {
    if (typeof st.handle.getFile !== 'function') return true;
    const seq = st.seq, id = st.projectId, here = () => st.seq === seq;
    let f, text;
    try { f = await st.handle.getFile(); } catch (e) {
      if (!here()) return false;
      if (!e || e.name !== 'NotFoundError') throw e;
      if (st.force) return true;
      if (++st.badReads < 4) return later(); // a program that synchronizes the folder is just replacing it
      const share = PID.Share.record(id), h = (st.root || st.was) && share ? await PID.Folder.find(share.id, project().name) : null;
      if (!here()) return false;
      if (h) return await link(h, id) ? later() : false; // it was renamed or moved in the folder
      pause('gone');
      return false;
    }
    if (!here()) return false;
    const stamp = stampOf(f);
    if (stamp === st.stamp) return true;
    if (f.size && busy()) return later(); // from an empty file nothing comes into the drawing
    try { text = await f.text(); } catch (e) { return here() ? later() : false; } // it is being written at this moment
    if (!here()) return false;
    if (!text.trim() && (st.force || !st.stamp)) { st.stamp = stamp; return true; } // a new file
    let data = null;
    try { data = JSON.parse(text); } catch (e) { /* half synchronized, or damaged */ }
    const fresh = async () => { try { return here() && stampOf(await st.handle.getFile()) === stamp; } catch (e) { return false; } };
    const res = data ? await PID.Share.take(data, st.handle.name, { replace: st.force, still: here, busy, fresh, quiet: st.leaving }) : 'error';
    if (!here()) return false;
    if (res === 'ask') { st.leaving = false; return false; }
    if (st.force && /^(error|foreign)$/.test(res)) { st.stamp = stamp; return true; } // the user has said that this file is to be replaced
    if (res === 'busy') return later();
    if (/^(later|foreign|newer)$/.test(res)) { pause(res); return false; }
    if (res === 'error') { if (++st.badReads < 4) return later(); pause('damaged'); return false; }
    st.badReads = 0;
    st.stamp = stamp;
    return true;
  }

  /** Write the current drawing to the linked file now, after taking over changes in it. Resolves true when it is up to date. */
  async function writeNow() {
    schedule.cancel();
    clearTimeout(st.retry);
    if (!st.handle || st.state === 'paused') return false;
    const cur = project(), seq = st.seq, id = st.projectId, here = () => st.seq === seq;
    if (!cur || cur.id !== id) return false;
    if (st.writing && st.writing.seq === seq) { st.again = true; return st.writing.done; }
    st.again = false;
    const run = st.writing = { seq }; // one to the file before this one may still be running: it leaves everything alone from now on
    run.done = (async () => {
      try {
        const can = await allowed(false);
        if (!here()) return false;
        if (can !== 'granted') { pause(); return false; }
        if (!await readBack()) return false;
        await PID.Share.packVersions(id);
        if (!here()) return false;
        leaveField();
        if (PID.app.doc.dirty) return later(); // in the middle of something
        const edits = st.edits;
        if (!PID.Share.outdated()) { arrived(edits); return true; }
        const data = payload(), state = await PID.Share.stamp(id, data, { linked: true });
        await PID.Share.addVersions(id, data, state);
        if (!here()) return false;
        const text = textOf(data), handle = st.handle, w = await handle.createWritable(), stop = async () => { try { if (w.abort) await w.abort(); } catch (e) { /* it was not written anyway */ } };
        let same;
        try {
          await w.write(text);
          // the last look before the file is replaced: somebody else may have been faster
          same = !handle.getFile || !st.stamp || stampOf(await handle.getFile()) === st.stamp;
        } catch (e) { await stop(); throw e; }
        if (!here() || !same) { await stop(); return here() ? later() : false; }
        await w.close();
        if (!here()) return false;
        if (handle.getFile) {
          const f = await handle.getFile(), is = await stateIn(f);
          if (!here()) return false;
          if (is !== state.id) { st.stamp = '?'; return later(); } // somebody else was faster
          st.stamp = stampOf(f);
        }
        PID.Share.written(state);
        if (st.dropped) { st.dropped = false; await saveLink(id, handle, st.path ? { path: st.path } : st.was ? { was: st.was } : null); if (!here()) return false; }
        st.force = false;
        st.lastWrite = Date.now();
        arrived(edits);
        PID.bus.emit('filelink:written', { fileName: handle.name, size: text.length });
        return true;
      } catch (e) {
        if (!here()) return false;
        if (e && e.name === 'NotAllowedError') { pause(); return false; }
        console.warn('[PID.FileLink] write failed:', e);
        st.error = (e && e.message) || 'unknown error';
        if (++st.fails === 1) toast(`Could not write "${nameOf()}" (${st.error}). Your changes are saved in this browser, and it is tried again.`, 'error', { timeout: 7000 });
        return later(AGAIN[Math.min(st.fails, AGAIN.length) - 1]);
      } finally {
        if (st.writing === run) {
          st.writing = null;
          if (st.again && here() && !st.fails) schedule();
          st.again = false;
        }
        PID.bus.emit('filelink:progress');
      }
    })();
    return run.done;
  }
  /** What was changed up to here is in the file. */
  function arrived(edits) {
    st.done = edits;
    if (st.fails) { if (st.fails > 1) toast(`"${nameOf()}" is up to date again.`, 'success'); st.fails = 0; st.error = ''; }
    if (st.state !== 'active') setState('active');
  }
  const textOf = data => { const text = JSON.stringify(data, null, 2); return text.length > 2e6 ? JSON.stringify(data) : text; };
  /** Write a file that nobody has open. */
  async function put(handle, data) {
    const w = await handle.createWritable();
    await w.write(textOf(data));
    await w.close();
  }
  /** Id of the state in a file, from its beginning. */
  async function stateIn(f) {
    const m = /"sync":\s*\{\s*"v":\s*\d+,\s*"id":\s*"([^"]*)"/.exec(await f.slice(0, 65536).text());
    return m ? m[1] : '';
  }
  /** Has the file changed? Then take the changes over. */
  async function look() {
    if (st.state !== 'active' || !st.handle || !st.handle.getFile || document.hidden || (st.writing && st.writing.seq === st.seq)) return;
    const seq = st.seq;
    try { if (stampOf(await st.handle.getFile()) === st.stamp) return; } catch (e) { if (!e || e.name !== 'NotFoundError') return; }
    if (seq === st.seq) writeNow();
  }
  const schedule = PID.debounce(() => { const wait = st.lastWrite + GAP - Date.now(); if (wait > 0) later(wait); else writeNow(); }, WRITE_DELAY);
  /** Something was changed here. */
  function changed() {
    if (st.state === 'none') { if (PID.Folder && !st.opening) PID.Folder.adopt(true); return; }
    st.edits++;
    if (st.state === 'active') schedule();
    PID.bus.emit('filelink:progress');
  }
  /** Is there something here that is not in the file yet? */
  const pending = () => st.state === 'active' && st.edits !== st.done;
  /** The project is about to be closed: get into the file what is not in it yet. Nobody works in it any more, so no field and no
   *  window is waited for, and nobody is asked: what needs an answer stays here until the project is open again. Resolves false
   *  when the file does not have everything. */
  async function finish() {
    const seq = st.seq, end = Date.now() + LEAVE, wait = ms => new Promise(r => setTimeout(r, ms)), open = () => st.seq === seq && pending();
    st.leaving = true;
    while (st.leaving && open() && Date.now() < end) if (!await Promise.race([writeNow(), wait(end - Date.now())]) && st.leaving && open()) await wait(300); // eslint-disable-line no-await-in-loop
    st.leaving = false;
    return !open();
  }

  /* ---------------------------------------------- commands --------------------------------------------------- */

  const sameFile = async (a, b) => { try { return a === b || !!(a.isSameEntry && await a.isSameEntry(b)); } catch (e) { return false; } };
  /** false: it was deleted or renamed. */
  const isThere = async h => { try { await h.getFile(); return true; } catch (e) { return !e || e.name !== 'NotFoundError'; } };

  /** {path} when the file is in the projects folder. */
  async function place(handle, dir = PID.Folder && PID.Folder.dir) {
    try { const path = dir && await dir.resolve(handle); return path ? { path } : null; } catch (e) { return null; }
  }
  const remember = async (projectId, handle) => saveLink(projectId, handle, await place(handle));
  /** From now on the open project is saved to this file. force = what is in it is replaced. Resolves false when something else was
   *  opened or linked meanwhile. */
  async function link(handle, projectId, { force = false } = {}) {
    const was = st.seq, at = await place(handle);
    if (was !== st.seq || !project() || project().id !== projectId) return false;
    const seq = ++st.seq;
    clearTimeout(st.retry);
    PID.Share.linked();
    Object.assign(st, NEW, { handle, projectId, root: at && PID.Folder.dir, path: at && at.path, inside: true, force });
    await saveLink(projectId, handle, at);
    if (seq !== st.seq) return false;
    setState('active');
    return true;
  }
  /** Another projects folder was chosen, or none. was = name of the one before: files that stay in it are asked about. */
  async function moved(dir, was = '') {
    const at = async l => await place(l.handle, dir) || (was && (l.path || l.was) ? { was: l.was || was } : null);
    for (const l of await links()) if (l.path || l.was || dir) await saveLink(l.projectId, l.handle, await at(l)); // eslint-disable-line no-await-in-loop
    await placed(dir);
  }
  /** Where the file of the open project is now, seen from the projects folder. */
  async function placed(dir) {
    const seq = st.seq, l = here(), at = l && await place(l.handle, dir);
    if (l && seq === st.seq) Object.assign(st, { root: at ? dir : null, path: at && at.path, was: at ? '' : ((await loadLink(l.projectId)) || {}).was || '' });
  }
  /** Another tab has changed where the open project is saved: here it goes to the same file from now on. */
  async function follow(projectId) {
    const cur = project(), seq = st.seq, had = st.handle;
    if (!cur || cur.id !== projectId || st.opening || !supported()) return;
    const rec = await loadLink(projectId), next = (rec && rec.handle) || null;
    if (next ? had && await sameFile(next, had) : !had) return;
    if (seq !== st.seq) return;
    if (!next && !(rec && rec.off)) { st.dropped = true; return; } // the project was deleted there. When somebody goes on with it here it is saved again, and so is where its file is
    if (!next) toast(`This project is not saved to "${had.name}" any more: that was stopped in another tab.`, 'info', { timeout: 7000 });
    await onProjectOpened();
  }
  /** The open project waits for the folder, or does not any more. all = also the file it has. */
  function waitForFolder() { st.projectId = project().id; pause('folder'); }
  function forget(all) { if (!st.handle || all) { st.seq++; clearTimeout(st.retry); Object.assign(st, NEW); setState('none'); } }

  async function saveToFile() {
    const cur = project();
    if (!supported()) {
      toast('This browser cannot save into a folder; a copy of the project file is downloaded instead. Use Chrome or Edge to keep a file up to date automatically.', 'info', { timeout: 7000 });
      return PID.Export ? PID.Export.exportProject({ silent: true, versions: false }) : false;
    }
    if (!cur) { toast('Open a project first.', 'warn'); return false; }
    let handle;
    try {
      const dir = PID.Folder && PID.Folder.dir;
      handle = await window.showSaveFilePicker(Object.assign({ suggestedName: `${fileBase(cur.name)}.pid.json`, types: TYPES }, dir ? { startIn: dir } : null));
    } catch (e) {
      if (e && e.name === 'AbortError') return false;
      toast(`The file could not be chosen (${(e && e.message) || e}).`, 'error');
      return false;
    }
    if (!await link(handle, cur.id, { force: true })) return false; // a file chosen for saving is replaced (the file dialog has asked)
    const ok = await writeNow();
    if (ok) {
      toast(`Saving to "${handle.name}". Every change is now written to this file as well.`, 'success', Object.assign({ timeout: 7000 }, PID.Share.userName() ? {} : { action: { label: 'Add your name', onClick: () => showShare() } }));
      log(`Linked to file "${handle.name}"`);
    }
    return ok;
  }

  async function openFile() {
    if (!supported()) return C.run('file.importJSON');
    let handle;
    try {
      [handle] = await window.showOpenFilePicker({ types: TYPES, multiple: false });
    } catch (e) {
      if (e && e.name === 'AbortError') return false;
      toast(`The file could not be opened (${(e && e.message) || e}).`, 'error');
      return false;
    }
    return openHandle(handle);
  }

  /** Open a file handle (from the picker, or a .pid.json double-clicked with the installed app): the project it belongs to, or
   *  a new one. Both are linked to the file. */
  async function openHandle(handle) {
    st.opening = true;
    try { return await openIt(handle); } finally { st.opening = false; }
  }
  async function openIt(handle) {
    const file = await handle.getFile();
    let data = null;
    try { data = JSON.parse(await file.text()); } catch (e) { /* importProject tells the user */ }
    const have = await PID.Share.projectOf(data), at = have && await linkOf(have.id);
    let id = have && have.id, own = false;
    if (at && !await sameFile(at.handle, handle) && await isThere(at.handle)) { // the project is saved somewhere else
      const c = await PID.Share.known(handle.name, have, at.name);
      if (!c) return false;
      if (c === 'take') {
        const was = project();
        if (!await PID.Projects.open(id)) return false;
        st.opening = false;
        if (project() !== was) await onProjectOpened(); // its own file first
        await PID.Share.mergeFile(file, data);
        return true;
      }
      own = true;
    }
    if (have && !own) { if (!await PID.Projects.open(id)) return false; } else {
      const rec = PID.Export ? await PID.Export.importProject(file, { own, keepName: !own }) : null;
      if (!rec || !rec.id) return false;
      if (own) { // others may be working with this file: it stays what it is
        st.opening = false;
        await onProjectOpened();
        toast(`"${rec.name}" is a project of its own now, and "${handle.name}" stays as it is.${PID.Folder && PID.Folder.dir ? '' : ' File ▸ Save to file… gives the new project its own file.'}`, 'info', { timeout: 9000 });
        return true;
      }
      id = rec.id;
    }
    if (!await link(handle, id)) return false;
    if (await allowed(true) !== 'granted') { pause(); return true; }
    log(`Linked to file "${handle.name}"`);
    await writeNow();
    return true;
  }

  /** File ▸ Shared file…: where the project is kept, who has changed it last, and the name others see. */
  async function showShare() {
    const cur = project();
    if (!cur) return null;
    const el = UI.el, r = PID.Share.last(), s = status();
    const when = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString(); };
    const name = el('input', { type: 'text', class: 'input', value: PID.Share.userName(), maxlength: 60, placeholder: 'For example your initials', 'aria-label': 'Your name' });
    name.addEventListener('change', () => PID.Share.userName(name.value));
    const rows = [['File', supported() ? s.text || 'Not saved to a file' : 'This browser cannot keep a file up to date (Chrome and Edge can)'],
      ['Last change in the file', r && r.at ? `${when(r.at)}${r.by ? ` by ${r.by}` : ''}` : '—'], ['Your name', name]];
    return UI.modal({
      title: 'Shared file', width: 580, className: 'share-modal', onClose: () => PID.Share.userName(name.value),
      body: [el('table', { class: 'health-table' }, ...rows.map(([k, v]) => el('tr', null, el('th', null, k), el('td', null, v)))),
        el('p', { class: 'form-note' }, 'Save the project to a folder that the other computers can reach (OneDrive, SharePoint, a network drive), and open the file there with File ▸ Open file…. Changes from everybody are combined; when two people change the same value, you are asked. For all projects at once: File ▸ Projects folder….'),
        el('p', { class: 'form-note' }, 'Without a shared folder: export the project file, change the copy on the other computer, export it there and bring it back with “Changes from a copy…”.')],
      buttons: [{ label: 'Changes from a copy…', left: true, onClick: () => { C.run('share.mergeFile'); return true; } }, { label: 'Open file…', onClick: () => { C.run('file.openFile'); return true; } },
        { label: s.state === 'paused' ? 'Reconnect' : 'Save to file…', onClick: () => { C.run(s.state === 'paused' ? 'file.reconnectFile' : 'file.saveToFile'); return true; } }, { label: 'Close', primary: true }],
    });
  }

  async function unlink() {
    const id = st.projectId, name = st.handle && st.handle.name;
    if (!id) return false;
    forget(true);
    await saveLink(id, null, { off: true });
    toast(name ? `Stopped saving to "${name}". The file keeps its last saved state.` : `This project gets no file in the folder "${PID.Folder.dir ? PID.Folder.dir.name : ''}".`, 'info');
    if (name) log(`Unlinked from file "${name}"`);
    return true;
  }

  async function onProjectOpened() {
    schedule.cancel();
    clearTimeout(st.retry);
    const cur = project(), seq = ++st.seq;
    Object.assign(st, NEW);
    setState('none');
    if (!cur || !supported() || st.opening) return;
    const rec = await loadLink(cur.id);
    if (PID.Folder) await PID.Folder.ready();
    if (seq !== st.seq) return; // it was linked to a file, or another project was opened meanwhile
    if (!rec || !rec.handle) { if (PID.Folder) PID.Folder.adopt(cur.updatedAt > cur.createdAt); return; }
    const dir = PID.Folder && PID.Folder.dir;
    PID.Share.linked();
    Object.assign(st, { handle: rec.handle, projectId: cur.id, root: rec.path && dir ? dir : null, path: rec.path || null, was: rec.was || '' });
    const p = await allowed(false);
    if (seq !== st.seq) return;
    if (p !== 'granted') { pause(); return; }
    setState('active');
    await writeNow();
  }

  function log(text) {
    if (PID.History && typeof PID.History.log === 'function') { try { PID.History.log('export', text); } catch (e) { /* ignore */ } }
  }
  function fileBase(name) {
    return String(name || 'project').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100) || 'project';
  }

  function init() {
    const free = sc => !C.all().some(c => (c.shortcut || []).some(s => C.format(s).toLowerCase() === sc.toLowerCase()));
    C.register('file.saveToFile', { label: 'Save to file…', icon: 'save', group: 'file', shortcut: free('Ctrl+Shift+S') ? 'Ctrl+Shift+S' : undefined, enabled: () => !!project(), run: () => saveToFile() });
    C.register('file.openFile', { label: 'Open file…', icon: 'folder-open', group: 'file', run: () => openFile() });
    C.register('file.unlinkFile', { label: 'Stop saving to file', icon: 'unlink', group: 'file', enabled: () => !!st.projectId, run: () => unlink() });
    C.register('file.reconnectFile', { label: 'Reconnect to saved file', icon: 'refresh', group: 'file', enabled: () => st.state === 'paused', run: () => repair() });
    C.register('file.share', { label: 'Shared file…', icon: 'git-branch', group: 'file', enabled: () => !!project(), run: () => showShare() });
    PID.bus.on('project:opened', () => { onProjectOpened(); });
    if (typeof BroadcastChannel === 'function') {
      tabs = new BroadcastChannel(DB);
      tabs.onmessage = e => { const id = e.data && e.data.projectId; if (id === FOLDER) { if (PID.Folder) PID.Folder.changed(); } else follow(id); };
    }
    // undo, redo and a restored version change the drawing without a commit
    PID.bus.on('doc:loaded', e => { if (e && !/^(open|new|sheet|sync)$/.test(e.reason || 'open')) changed(); });
    setInterval(look, POLL);
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    // a value that is being typed is not in the drawing yet (busy)
    document.addEventListener('input', e => { const a = e.target; if (a && a.matches && a.matches('input:not([type=search]), textarea, select, [contenteditable]')) { st.typing = a; st.typed = Date.now(); } }, true);
    document.addEventListener('change', e => { if (e.target === st.typing) st.typing = null; }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === st.typing) st.typing = null; }, true); // entered, and no 'change' comes then. A new line in a longer text sends 'input' after this
    document.addEventListener('focusin', e => { st.focused = UI.isTyping(e) ? Date.now() : 0; }, true);
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) document.addEventListener(t, e => { st.pressed = e.buttons ? Date.now() : 0; }, true);
    PID.bus.on('share:known', () => { if (st.state === 'none') onProjectOpened(); });
    for (const e of ['doc:commit', 'project:renamed']) PID.bus.on(e, () => changed());
    PID.bus.on('versions:change', e => { if (e && e.projectId === st.projectId) changed(); });
    PID.bus.on('project:deleted', e => { dropLink(e.id); });
    PID.bus.on('share:merged', () => changed()); // what came with a copy belongs in the file, too
    // write pending changes before the page goes away
    window.addEventListener('pagehide', () => { if (pending()) writeNow(); });
    if (project()) onProjectOpened();
  }

  PID.FileLink = { init, supported, status, saveToFile, openFile, openHandle, link, unlink, reconnect, repair, writeNow, pending, finish, inHand, payload, put, permission, fileBase, links, allLinks, linkOf, remember, moved, placed, follow, waitForFolder, forget, store: { FOLDER, save: saveLink, load: loadLink, drop: dropLink }, sync: () => writeNow(), showShare, _st: st };
})(window.PID);
