/* P&ID Designer — filelink.js: PID.FileLink (save a project to a real file on disk, ROADMAP F6)
 *
 * File ▸ Save to file… (Ctrl+Shift+S) links the open project to a .pid.json file the user picks — on the desktop, in a
 * OneDrive / SharePoint / Git folder — and from then on every change is also written to that file (about a second
 * after it is made). File ▸ Open file… opens a .pid.json as a new project and links it the same way. The browser
 * store stays the working copy (versions, activity, undo); the file holds the current drawing in the normal project
 * file format, so File ▸ Import and other computers can open it.
 *
 * Uses the File System Access API (Chrome, Edge). Other browsers fall back to downloading the project file.
 * Links survive a reload: the file handle is kept in IndexedDB 'pid-filelinks'. The browser asks again for
 * permission after a restart; until it is given, writing is paused and a toast offers "Reconnect".
 * Public API: PID.FileLink = { init, supported(), status(), saveToFile(), openFile(), openHandle(h), unlink(), reconnect(),
 *   writeNow() }.
 * Bus: 'filelink:change' {state, fileName, projectId}.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI, C = PID.Commands;
  const DB = 'pid-filelinks', STORE = 'handles';
  const WRITE_DELAY = 1200;
  const TYPES = [{ description: 'P&ID Designer project', accept: { 'application/json': ['.pid.json', '.json'] } }];

  // turn: goes up when a project opens and when a file is linked or unlinked; what was looked up in an earlier turn is dropped
  const st = { turn: 0, handle: null, projectId: null, state: 'none', lastWrite: 0, writing: null, again: false, warned: false, toast: null };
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
  const saveLink = (projectId, handle) => tx('readwrite', s => s.put({ projectId, handle, name: handle.name, time: Date.now() }));
  const loadLink = projectId => tx('readonly', s => s.get(projectId));
  const dropLink = projectId => tx('readwrite', s => s.delete(projectId));

  /* ---------------------------------------------- state ------------------------------------------------------ */

  function setState(state) {
    st.state = state;
    if (st.toast && state !== 'paused') { st.toast.close(); st.toast = null; }
    PID.bus.emit('filelink:change', { state, fileName: st.handle ? st.handle.name : null, projectId: st.projectId });
  }

  function status() {
    return { supported: supported(), state: st.state, fileName: st.handle ? st.handle.name : null, projectId: st.projectId, lastWrite: st.lastWrite };
  }

  async function permission(handle, ask) {
    if (!handle || typeof handle.queryPermission !== 'function') return 'granted';
    try {
      let p = await handle.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted' && ask && typeof handle.requestPermission === 'function') p = await handle.requestPermission({ mode: 'readwrite' });
      return p;
    } catch (e) { return 'denied'; }
  }

  function pause() {
    setState('paused');
    if (st.toast) return;
    const name = st.handle ? st.handle.name : 'the file';
    st.toast = toast(`Changes are not being written to "${name}" until you allow it again. They are still saved in this browser.`, 'warn', {
      timeout: 0, action: { label: 'Reconnect', onClick: () => { st.toast = null; reconnect(); } },
    });
  }

  async function reconnect() {
    if (!st.handle) return false;
    const p = await permission(st.handle, true);
    if (p !== 'granted') { pause(); return false; }
    setState('active');
    await writeNow();
    return true;
  }

  /* ---------------------------------------------- writing ---------------------------------------------------- */

  function payload() {
    const d = PID.app && PID.app.doc;
    const p = project() || {};
    return {
      format: (PID.Export && PID.Export.FORMAT) || 'pid-designer-project',
      version: (PID.Export && PID.Export.FORMAT_VERSION) || 1,
      app: PID.version || '1.0.0',
      exportedAt: new Date().toISOString(),
      project: { name: p.name || 'Untitled project', description: p.description || '', createdAt: p.createdAt || null, updatedAt: Date.now() },
      doc: d.toJSON(),
    };
  }

  /** Write the current drawing to the linked file now. Resolves true when written. */
  async function writeNow() {
    schedule.cancel();
    if (!st.handle || st.state === 'paused') return false;
    const cur = project();
    if (!cur || cur.id !== st.projectId) return false;
    if (st.writing) { st.again = true; return st.writing; }
    st.writing = (async () => {
      try {
        if (await permission(st.handle, false) !== 'granted') { pause(); return false; }
        let text = JSON.stringify(payload(), null, 2);
        if (text.length > 2e6) text = JSON.stringify(payload());
        const w = await st.handle.createWritable();
        await w.write(text);
        await w.close();
        st.lastWrite = Date.now();
        st.warned = false;
        if (st.state !== 'active') setState('active');
        PID.bus.emit('filelink:written', { fileName: st.handle.name, size: text.length });
        return true;
      } catch (e) {
        if (e && e.name === 'NotAllowedError') { pause(); return false; }
        console.warn('[PID.FileLink] write failed:', e);
        if (!st.warned) { st.warned = true; toast(`Could not write "${st.handle.name}" (${(e && e.message) || 'unknown error'}). Your changes are still saved in this browser.`, 'error', { timeout: 7000 }); }
        return false;
      } finally {
        st.writing = null;
        if (st.again) { st.again = false; schedule(); }
      }
    })();
    return st.writing;
  }
  const schedule = PID.debounce(() => { writeNow(); }, WRITE_DELAY);

  /* ---------------------------------------------- commands --------------------------------------------------- */

  async function link(handle, projectId) {
    const turn = ++st.turn;
    st.handle = handle; st.projectId = projectId; st.lastWrite = 0;
    await saveLink(projectId, handle);
    if (turn === st.turn) setState('active');
  }

  async function saveToFile() {
    const cur = project();
    if (!supported()) {
      toast('This browser cannot save into a folder; a copy of the project file is downloaded instead. Use Chrome or Edge to keep a file up to date automatically.', 'info', { timeout: 7000 });
      return PID.Export ? PID.Export.exportProject({ silent: true, versions: false }) : false;
    }
    if (!cur) { toast('Open a project first.', 'warn'); return false; }
    let handle;
    try {
      handle = await window.showSaveFilePicker({ suggestedName: `${fileBase(cur.name)}.pid.json`, types: TYPES });
    } catch (e) {
      if (e && e.name === 'AbortError') return false;
      toast(`The file could not be chosen (${(e && e.message) || e}).`, 'error');
      return false;
    }
    await link(handle, cur.id);
    const ok = await writeNow();
    if (ok) {
      toast(`Saving to "${handle.name}". Every change is now written to this file as well.`, 'success', { timeout: 5000 });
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

  /** Open a file handle (from the picker, or a .pid.json double-clicked with the installed app) as a new, linked project. */
  async function openHandle(handle) {
    const file = await handle.getFile();
    const rec = PID.Export ? await PID.Export.importProject(file) : null;
    if (!rec || !rec.id) return false;
    await link(handle, rec.id);
    if (await permission(handle, true) !== 'granted') pause();
    else log(`Linked to file "${handle.name}"`);
    return true;
  }

  async function unlink() {
    if (!st.projectId) return false;
    const name = st.handle && st.handle.name;
    st.turn++;
    await dropLink(st.projectId);
    st.handle = null; st.projectId = null; st.lastWrite = 0;
    setState('none');
    toast(`Stopped saving to "${name}". The file keeps its last saved state.`, 'info');
    log(`Unlinked from file "${name}"`);
    return true;
  }

  async function onProjectOpened() {
    schedule.cancel();
    const cur = project(), turn = ++st.turn;
    st.handle = null; st.projectId = null; st.lastWrite = 0;
    if (!cur || !supported()) { setState('none'); return; }
    const rec = await loadLink(cur.id);
    if (turn !== st.turn) return;
    if (!rec || !rec.handle || (project() && project().id !== cur.id)) { setState('none'); return; }
    st.handle = rec.handle; st.projectId = cur.id;
    const p = await permission(rec.handle, false);
    if (turn !== st.turn) return;
    if (p === 'granted') setState('active'); else pause();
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
    C.register('file.reconnectFile', { label: 'Reconnect to saved file', icon: 'refresh', group: 'file', enabled: () => st.state === 'paused', run: () => reconnect() });
    PID.bus.on('project:opened', () => { onProjectOpened(); });
    PID.bus.on('doc:commit', () => { if (st.state === 'active' && st.projectId) schedule(); });
    PID.bus.on('project:renamed', () => { if (st.state === 'active' && st.projectId) schedule(); });
    // write pending changes before the page goes away
    window.addEventListener('pagehide', () => { if (schedule.pending && schedule.pending()) writeNow(); });
    if (project()) onProjectOpened();
  }

  PID.FileLink = { init, supported, status, saveToFile, openFile, openHandle, unlink, reconnect, writeNow, _st: st };
})(window.PID);
