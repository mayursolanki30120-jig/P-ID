/* P&ID Designer — folder.js: PID.Folder (all projects in one folder; ROADMAP F6, ARCHITECTURE §17.11)
 * File ▸ Projects folder…: the user chooses a folder once, for example one in OneDrive or on a network drive. From then on
 * every project that is changed has a file there, which js/filelink.js keeps up to date, and the project manager shows the
 * projects in the folder that are not in this browser yet. With the same folder on another computer all projects are there.
 *
 * Which file belongs to which project is told by project.shareId at the beginning of the file, so files may be renamed or
 * moved into subfolders. A copy that was changed somewhere else (OneDrive makes one when two computers were offline) is
 * offered to be combined. Deleting a project in the browser leaves its file alone.
 * The handle of the folder is kept with the ones of the files (PID.FileLink.store). A project that shall have no file
 * ("Stop saving to file") does not get one. When another folder is chosen, the projects that have a file in it go on with that
 * one (a renamed folder is just chosen again); the others stay with their files in the folder before, and the window asks.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI, F = PID.FileLink;
  const el = (...a) => UI.el(...a);
  const DEPTH = 2, MAX_FILES = 1000, AT_ONCE = 8, ENDING = /\.pid\.json$/i;
  const st = { dir: null, ready: null, turn: Promise.resolve(), told: false, heads: new Map(), no: new Set() };
  const project = () => (PID.app && PID.app.project) || null;
  const supported = () => typeof window.showDirectoryPicker === 'function' && F.supported();
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const toast = (msg, type, opts) => UI.toast(msg, Object.assign({ type: type || 'info' }, opts || {}));
  const allowed = ask => F.permission(st.dir, ask);
  let queue = Promise.resolve();
  const alone = fn => (navigator.locks && navigator.locks.request ? navigator.locks.request('pid-folder', fn) : (queue = queue.then(fn, fn)));

  /* ---------------------------------------------- what is in the folder ------------------------------------ */

  /** What the beginning of a project file says, or null: it is no project file, or a damaged one. */
  async function headOf(file) {
    for (const size of [65536, 1048576]) {
      const text = await file.slice(0, size).text(), end = /,\s*"doc"\s*:/.exec(text); // eslint-disable-line no-await-in-loop
      if (!end) { if (size >= file.size) return null; continue; }
      try {
        const j = JSON.parse(`${text.slice(0, end.index)}}`), s = j.sync || {};
        if (!/^pid-designer/.test(j.format) || !j.project) return null;
        return { name: String(j.project.name || ''), shareId: String(j.project.shareId || ''), id: String(s.id || ''), by: String(s.by || ''), at: Date.parse(s.at || j.exportedAt) || 0 };
      } catch (e) { return null; }
    }
    return null;
  }
  /** All project files: [{handle, path: [folder, …, name], name, size, head}]. */
  async function scan() {
    const out = [];
    const walk = async (dir, path) => {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') { if (path.length < DEPTH && !/^[.~$]/.test(name)) await walk(h, path.concat(name)); } else if (ENDING.test(name) && out.length < MAX_FILES) out.push({ handle: h, path: path.concat(name), name });
      }
    };
    await walk(st.dir, []);
    const look = async f => {
      try {
        const file = await f.handle.getFile(), key = f.path.join('/'), stamp = `${file.lastModified} ${file.size}`, old = st.heads.get(key);
        f.size = file.size;
        f.head = old && old.stamp === stamp ? old.head : await headOf(file);
        st.heads.set(key, { stamp, head: f.head });
      } catch (e) { f.size = 1; f.head = null; } // it cannot be read at the moment, so its name counts as taken
    };
    for (let i = 0; i < out.length; i += AT_ONCE) await Promise.all(out.slice(i, i + AT_ONCE).map(look)); // eslint-disable-line no-await-in-loop
    return out;
  }
  /** The file of a project. Of several copies the one with its name, else the one with the shortest name. */
  function fileOf(files, shareId, name) {
    const all = files.filter(f => shareId && f.head && f.head.shareId === shareId), first = `${F.fileBase(name)}.pid.json`.toLowerCase();
    return all.sort((a, b) => (b.name.toLowerCase() === first) - (a.name.toLowerCase() === first) || a.path.join('/').length - b.path.join('/').length)[0] || null;
  }
  /** The same for a file that was renamed or moved: its new place. */
  async function find(shareId, name) {
    if (!st.dir || !shareId) return null;
    try { const f = fileOf(await scan(), shareId, name); return f && f.handle; } catch (e) { return null; }
  }
  /** The file of a project when it may really have it, null: it gets a new one, false: the user has cancelled. Two plants that were
   *  made from the same file have the same origin, and with one file they would become one drawing. rec = {id, name, share}. */
  async function mine(f, rec) {
    if (!f || f.head.name === rec.name || ((rec.share && rec.share.file) || []).includes(f.head.id)) return f; // its name, or what this project has last read or written
    const c = await PID.Share.known(rec.name, null, f.name);
    if (c === 'take') return f;
    if (c !== 'own') { st.no.add(rec.id); return false; } // not again before the app is opened again
    if (project() && project().id === rec.id) await PID.Share.separate(); else await PID.Store.updateProject(rec.id, { share: { id: PID.uid('share'), seen: {}, file: [], gone: [] } });
    return null;
  }
  /** A new file for a project of this name. */
  function make(name, files) {
    const taken = new Set(files.filter(f => f.path.length === 1 && f.size).map(f => f.name.toLowerCase())), base = F.fileBase(name);
    let file = `${base}.pid.json`;
    for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${base} (${n}).pid.json`;
    return st.dir.getFileHandle(file, { create: true });
  }

  /** The files that have something this browser does not have: [{handle, name, title, by, at, copyOf}], the newest first.
   *  here = how many of the files belong to a project of this browser and have nothing new. */
  async function list() {
    const files = await scan(), projects = await PID.Store.listProjects(), links = new Map((await F.links()).map(l => [l.projectId, l]));
    const out = [];
    let here = 0;
    for (const f of files.filter(x => x.head)) {
      const h = f.head, p = h.shareId && projects.find(x => x.share && x.share.id === h.shareId), seen = p && ((project() && project().id === p.id && PID.Share.seen(p.id)) || p.share.seen || {});
      const l = p && links.get(p.id), linked = l && l.path && l.path.join('/') === f.path.join('/');
      if (p && (linked || (PID.ShareLib.validId(h.id) && PID.ShareLib.includes(seen, h.id)))) { here++; continue; }
      out.push({ handle: f.handle, name: f.path.join(' / '), title: h.name || f.name, by: h.by, at: h.at, copyOf: l ? p.name : '' });
    }
    out.sort((a, b) => b.at - a.at);
    return { list: out, here, damaged: files.filter(f => !f.head && f.size).length };
  }

  /* ---------------------------------------------- projects without a file --------------------------------- */

  /** The open project has no file: take the one it has in the folder, or make one when it was changed here. One after the other: to
   *  look through a large folder takes a while, and meanwhile the project may be changed, or another one opened. */
  function adopt(edited) {
    const cur = project();
    return (st.turn = st.turn.then(() => take(cur, edited)));
  }
  async function take(cur, edited) {
    await st.ready;
    const free = () => project() === cur && F.status().state === 'none';
    if (!st.dir || !cur || !free() || await F.store.load(cur.id)) return false;
    if (await allowed(false) !== 'granted') { if (edited && free()) F.waitForFolder(); return false; }
    try {
      return await alone(async () => {
        const got = await F.store.load(cur.id); // another tab may have been faster
        if (got) return !!(got.handle && free() && await F.link(got.handle, cur.id));
        const files = await scan(), share = PID.Share.record(cur.id), found = fileOf(files, share && share.id, cur.name);
        if ((!found && !edited) || (found && st.no.has(cur.id)) || !free()) return false;
        const own = await mine(found, { id: cur.id, name: cur.name, share });
        if (own === false || !free()) return false;
        const h = own ? own.handle : await make(cur.name, files);
        if (!free()) { if (!own && !(await h.getFile()).size) await st.dir.removeEntry(h.name); return false; } // it was given a file meanwhile
        if (!await F.link(h, cur.id)) return false;
        st.told = false;
        return true;
      }) && F.writeNow();
    } catch (e) {
      console.warn('[PID.Folder]', e);
      if (edited && !st.told) { st.told = true; toast(`"${cur.name}" could not be saved in the folder "${st.dir ? st.dir.name : ''}" (${(e && e.message) || e}). It is saved in this browser, and it is tried again with the next change.`, 'warn', { timeout: 9000 }); }
      return false;
    }
  }

  /** The projects of this browser that are not saved in this folder: {rest: without a file, off: how many of them shall have none,
   *  left: still saved in the folder that was used before, was: its name}. */
  async function others() {
    const all = new Map((await F.allLinks()).map(l => [l.projectId, l])), list = (await PID.Store.listProjects()).filter(p => !p.unreadable), of = p => all.get(p.id) || {};
    const rest = list.filter(p => !of(p).handle), left = list.filter(p => of(p).handle && of(p).was);
    return { rest, off: rest.filter(p => of(p).off).length, left, was: Array.from(new Set(left.map(p => of(p).was))).map(n => `"${n}"`).join(', ') };
  }
  /** Save these projects of this browser in the folder from now on. Resolves how many it were. */
  async function putAll(list) {
    let n = 0;
    const cur = project();
    if (PID.History) await PID.History.flush();
    /* eslint-disable no-await-in-loop */
    for (const p of list || (await others()).rest) {
      st.no.delete(p.id);
      if (cur && cur.id === p.id) { await F.finish(); await F.store.drop(p.id); F.forget(true); if (await adopt(true)) n++; continue; }
      const done = await alone(async () => {
        const rec = await PID.Store.getProject(p.id), files = await scan();
        if (!rec || !rec.doc) return false;
        const own = await mine(fileOf(files, rec.share && rec.share.id, rec.name), rec);
        if (own === false) return false;
        const h = own ? own.handle : await make(rec.name, files);
        if (!own) { // the one that is there is combined with the project when it is opened
          const { share } = (await PID.Store.getProject(p.id)) || rec; // it may just have become a project of its own
          const data = F.payload(rec, rec.doc), state = await PID.Share.stamp(p.id, data, { share, linked: true });
          await PID.Share.addVersions(p.id, data, state, share && share.gone);
          await F.put(h, data);
        }
        await F.remember(p.id, h);
        return true;
      }).catch(e => { console.warn('[PID.Folder]', e); return false; });
      if (done) n++;
    }
    /* eslint-enable no-await-in-loop */
    return n;
  }

  /* ---------------------------------------------- choosing ------------------------------------------------- */

  async function choose() {
    let dir;
    try { dir = await window.showDirectoryPicker({ id: 'pid-projects', mode: 'readwrite' }); } catch (e) {
      if (!e || e.name !== 'AbortError') toast(`The folder could not be chosen (${(e && e.message) || e}).`, 'error');
      return false;
    }
    if (await F.permission(dir, true) !== 'granted') { toast(`Nothing can be saved in "${dir.name}" without your permission.`, 'warn'); return false; }
    const was = st.dir && st.dir.name;
    st.dir = dir;
    st.heads.clear();
    await F.moved(dir, was || '');
    await regain().catch(e => console.warn('[PID.Folder]', e));
    await F.store.save(F.store.FOLDER, dir); // now the other tabs may look
    await start();
    return true;
  }
  /** Projects that were saved in the folder before and have a file in this one go on with it: it was renamed or moved, or copied. */
  async function regain() {
    const { left } = await others();
    if (!left.length) return;
    const files = await scan(), cur = project();
    for (const p of left) {
      const f = fileOf(files, p.share && p.share.id, p.name);
      if (!f) continue;
      if (cur && cur.id === p.id) { if (await F.link(f.handle, p.id)) F.writeNow(); } else await F.remember(p.id, f.handle); // eslint-disable-line no-await-in-loop
    }
  }
  /** Another tab of this browser has chosen a folder, or none. */
  async function changed() {
    await st.ready;
    const l = await F.store.load(F.store.FOLDER);
    st.dir = (l && l.handle) || null;
    st.heads.clear();
    await F.placed(st.dir);
    if (F.status().state !== 'active') await start();
  }
  /** Ask for the permission again. Only in a click. */
  async function allow() {
    if (!st.dir || await allowed(true) !== 'granted') return false;
    const s = F.status();
    if (s.fileName) { if (s.state === 'paused') await F.reconnect(); } else if (s.state === 'paused') { F.forget(); await adopt(true); } else await start();
    return true;
  }
  /** The open project gets its file now when it was changed before. */
  async function start() {
    if (F.status().fileName) return;
    F.forget();
    const cur = project(), rec = cur && await PID.Store.getProject(cur.id);
    if (rec) await adopt(rec.updatedAt > rec.createdAt);
  }
  async function stop() {
    const name = st.dir && st.dir.name;
    st.dir = null;
    await F.store.drop(F.store.FOLDER);
    await F.moved(null);
    F.forget();
    toast(`New projects are not saved in "${name}" any more. The ones that have a file there keep it.`, 'info', { timeout: 6000 });
  }

  /* ---------------------------------------------- windows -------------------------------------------------- */

  function rows(found, leave) {
    return el('div', { class: 'folder-list' }, found.map(f => el('div', { class: 'folder-row' },
      el('span', { class: 'folder-name truncate', title: f.name }, f.title),
      el('span', { class: 'dim small truncate' }, [f.copyOf ? `${f.name}: other changes than in "${f.copyOf}"` : '', f.by, f.at ? PID.fmtDate(f.at) : ''].filter(Boolean).join(' · ')),
      el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': `${f.copyOf ? 'Combine' : 'Open'} ${f.title}`, onClick: () => { leave(); F.openHandle(f.handle); } }, f.copyOf ? 'Combine…' : 'Open'))));
  }
  /** Fill a part of the project manager. leave() closes it. */
  async function fill(host, leave) {
    await st.ready;
    const old = host._run = {};
    let parts = [];
    if (st.dir && await allowed(false) !== 'granted') {
      parts = [el('div', { class: 'folder-head' }, el('span', null, `The projects in the folder "${st.dir.name}" can be shown when you allow it again.`), el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => { if (await allow()) fill(host, leave); } }, 'Allow'))];
    } else if (st.dir) {
      try {
        const r = await list();
        if (r.list.length) parts = [el('div', { class: 'folder-head' }, el('span', null, `In the folder "${st.dir.name}", not in this browser yet:`)), rows(r.list, leave)];
      } catch (e) { parts = [el('div', { class: 'folder-head' }, `The folder "${st.dir.name}" cannot be read at the moment.`)]; }
    }
    if (host._run === old) host.replaceChildren(...parts);
  }

  /** File ▸ Projects folder… */
  async function show() {
    await st.ready;
    const body = el('div', { class: 'folder-body' });
    const p = text => el('p', { class: 'form-note' }, text);
    let modal = null;
    const leave = () => modal.close();
    const again = () => { leave(); show(); };
    const parts = [];
    if (!supported()) parts.push(p('This browser cannot save into a folder. Use Chrome or Edge for it, or take all projects along with File ▸ Export ▸ Backup and restore them on the other computer.'));
    else if (!st.dir) parts.push(p('Choose a folder that your computers have in common, for example in OneDrive or on a network drive. Every project that you change is then saved there as a file as well. Choose the same folder on the other computer, and all projects are there.'), p('Several people can work in the same folder at the same time: their changes are combined, and when two of them change the same value, you are asked.'));
    else {
      const ok = await allowed(false) === 'granted', { rest, off, left, was } = await others();
      let found = null;
      if (ok) { try { found = await list(); } catch (e) { found = null; } }
      parts.push(el('table', { class: 'health-table' }, el('tr', null, el('th', null, 'Folder'), el('td', null, st.dir.name)),
        el('tr', null, el('th', null, 'In it'), el('td', null, !ok ? 'Allow it again to see what is in it' : !found ? 'It cannot be read at the moment' : [`${plural(found.here + found.list.length, 'project')}${found.list.length ? `, ${found.list.length} with something that is not in this browser yet` : ''}`, found.damaged ? `${plural(found.damaged, 'file')} that cannot be read` : ''].filter(Boolean).join(' · ')))));
      if (found && found.list.length) parts.push(rows(found.list, leave));
      const put = (list, label) => el('button', { type: 'button', class: 'btn btn-sm', onClick: async e => {
        e.target.disabled = true;
        const n = await putAll(list), all = n === list.length;
        toast(all ? `${plural(n, 'project')} saved in "${st.dir.name}"` : `${n} of ${plural(list.length, 'project')} saved in "${st.dir.name}". The others could not be saved there.`, all ? 'success' : 'warn', all ? null : { timeout: 9000 });
        again();
      } }, label);
      if (ok && left.length) parts.push(el('div', { class: 'folder-head' }, el('span', null, `${plural(left.length, 'project')} of this browser ${left.length === 1 ? 'is' : 'are'} still saved in the folder ${was}, not in this one.`), put(left, 'Save here from now on')));
      if (ok && rest.length) {
        const stopped = !off ? '' : off === rest.length ? ` Saving was stopped for ${off === 1 ? 'it' : 'them'}.` : ` For ${off} of them saving was stopped.`;
        parts.push(el('div', { class: 'folder-head' }, el('span', null, `${plural(rest.length, 'project')} of this browser ${rest.length === 1 ? 'is' : 'are'} not saved in a file.${off === rest.length ? '' : ' A project gets its file when you change it.'}${stopped}`), put(rest, off === rest.length ? 'Save there again' : 'Save all there now')));
      }
    }
    body.replaceChildren(...parts);
    const act = fn => () => { fn().then(ok => { if (ok !== false) again(); }); return false; };
    modal = UI.modal({
      title: 'Projects folder', width: 640, className: 'folder-modal', body,
      buttons: [st.dir ? { label: 'Stop using it', left: true, onClick: act(stop) } : null, st.dir && await allowed(false) !== 'granted' ? { label: 'Allow again', primary: true, onClick: act(allow) } : null,
        supported() ? { label: st.dir ? 'Other folder…' : 'Choose folder…', primary: !st.dir, onClick: act(choose) } : null, { label: 'Close' }].filter(Boolean),
    });
    return modal;
  }

  function init() {
    PID.Commands.register('file.folder', { label: 'Projects folder…', icon: 'folder', group: 'file', run: () => show() });
    st.ready = F.store.load(F.store.FOLDER).then(l => { if (!st.dir) st.dir = (l && l.handle) || null; });
  }

  PID.Folder = { init, ready: () => st.ready, supported, adopt, changed, find, list, fill, putAll, choose, allow, stop, show, get dir() { return st.dir; } };
})(window.PID);
